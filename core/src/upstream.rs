use anyhow::{bail, Context, Result};
use serde::Serialize;
use std::net::SocketAddr;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use url::Url;

#[derive(Debug, Clone)]
pub enum UpstreamMode {
    Direct,
    Http {
        host: String,
        port: u16,
        auth_header: Option<String>,
    },
    Socks5 {
        host: String,
        port: u16,
        username: Option<String>,
        password: Option<String>,
    },
    Socks4 {
        host: String,
        port: u16,
    },
}

#[derive(Debug, Serialize)]
pub struct DetectResult {
    pub upstream: String,
    pub source: String,
    pub client_name: Option<String>,
    pub skipped_self: bool,
    pub error: Option<String>,
}

pub fn normalize_loopback(host: &str) -> &str {
    match host.trim().to_ascii_lowercase().as_str() {
        "localhost" | "127.0.0.1" | "::1" | "[::1]" | "0.0.0.0" => "127.0.0.1",
        _ => host.trim(),
    }
}

pub fn is_same_endpoint(h1: &str, p1: u16, h2: &str, p2: u16) -> bool {
    p1 == p2 && normalize_loopback(h1).eq_ignore_ascii_case(normalize_loopback(h2))
}

impl UpstreamMode {
    pub fn parse(raw: Option<&str>, self_host: &str, self_port: u16) -> Result<Self> {
        let Some(raw) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
            return Ok(Self::Direct);
        };
        let url = Url::parse(raw).with_context(|| format!("无效的上游代理地址: {}", raw))?;
        let scheme = url.scheme().to_ascii_lowercase();
        let host = url
            .host_str()
            .context("上游代理缺少主机名")?
            .trim_matches(['[', ']'])
            .to_string();
        let default_port = match scheme.as_str() {
            "http" => 80,
            "https" => 443,
            "socks5" | "socks5h" | "socks4" | "socks4a" => 1080,
            _ => bail!("不支持的上游协议: {}（仅支持 http/https/socks5/socks4）", scheme),
        };
        let port = url.port().unwrap_or(default_port);

        if is_same_endpoint(&host, port, self_host, self_port) {
            bail!(
                "检测到循环代理：上游代理 {}:{} 与当前监听地址 {}:{} 冲突",
                host,
                port,
                self_host,
                self_port
            );
        }

        match scheme.as_str() {
            "http" | "https" => {
                let auth_header = if !url.username().is_empty() {
                    let creds = format!(
                        "{}:{}",
                        url.username(),
                        url.password().unwrap_or("")
                    );
                    Some(format!("Basic {}", base64_encode(creds.as_bytes())))
                } else {
                    None
                };
                Ok(Self::Http {
                    host,
                    port,
                    auth_header,
                })
            }
            "socks5" | "socks5h" => {
                let username = if url.username().is_empty() {
                    None
                } else {
                    Some(url.username().to_string())
                };
                let password = url.password().map(|p| p.to_string());
                Ok(Self::Socks5 {
                    host,
                    port,
                    username,
                    password,
                })
            }
            "socks4" | "socks4a" => Ok(Self::Socks4 { host, port }),
            _ => unreachable!(),
        }
    }

    pub fn is_direct(&self) -> bool {
        matches!(self, Self::Direct)
    }

    pub async fn connect(&self, target_host: &str, target_port: u16) -> Result<TcpStream> {
        self.connect_with_dns(target_host, target_port, None).await
    }

    pub async fn connect_with_dns(
        &self,
        target_host: &str,
        target_port: u16,
        fast_dns: Option<&crate::netopt::FastDnsMap>,
    ) -> Result<TcpStream> {
        if let Some(dns) = fast_dns {
            if let crate::netopt::RouteDecision::PreferDirect(ips) = dns.decide(target_host).await {
                for ip in ips.into_iter().take(2) {
                    let addr = SocketAddr::new(ip, target_port);
                    if let Ok(Ok(stream)) = tokio::time::timeout(
                        Duration::from_millis(1200),
                        TcpStream::connect(addr),
                    )
                    .await
                    {
                        let _ = stream.set_nodelay(true);
                        return Ok(stream);
                    }
                }
            }
        }

        match self {
            UpstreamMode::Direct => {
                let stream = TcpStream::connect((target_host, target_port))
                    .await
                    .with_context(|| format!("直连 {}:{} 失败", target_host, target_port))?;
                let _ = stream.set_nodelay(true);
                Ok(stream)
            }
            UpstreamMode::Http {
                host,
                port,
                auth_header,
            } => {
                let mut stream = TcpStream::connect((host.as_str(), *port))
                    .await
                    .with_context(|| format!("连接 HTTP 上游 {}:{} 失败", host, port))?;
                let mut req = format!(
                    "CONNECT {target_host}:{target_port} HTTP/1.1\r\nHost: {target_host}:{target_port}\r\n"
                );
                if let Some(auth) = auth_header {
                    req.push_str(&format!("Proxy-Authorization: {auth}\r\n"));
                }
                req.push_str("\r\n");
                stream.write_all(req.as_bytes()).await?;

                tokio::time::timeout(Duration::from_secs(12), read_connect_header(&mut stream))
                    .await.context("HTTP 上游 CONNECT 响应超时")??;
                Ok(stream)
            }
            UpstreamMode::Socks5 {
                host,
                port,
                username,
                password,
            } => {
                let mut stream = TcpStream::connect((host.as_str(), *port))
                    .await
                    .with_context(|| format!("连接 SOCKS5 上游 {}:{} 失败", host, port))?;

                // 握手协商
                if username.is_some() {
                    stream.write_all(&[0x05, 0x02, 0x00, 0x02]).await?;
                } else {
                    stream.write_all(&[0x05, 0x01, 0x00]).await?;
                }
                let mut method_resp = [0u8; 2];
                stream.read_exact(&mut method_resp).await?;
                if method_resp[0] != 0x05 {
                    bail!("SOCKS5 版本异常");
                }
                if method_resp[1] == 0x02 {
                    let u = username.as_deref().unwrap_or("").as_bytes();
                    let p = password.as_deref().unwrap_or("").as_bytes();
                    let mut auth = Vec::with_capacity(3 + u.len() + p.len());
                    auth.push(0x01);
                    auth.push(u.len() as u8);
                    auth.extend_from_slice(u);
                    auth.push(p.len() as u8);
                    auth.extend_from_slice(p);
                    stream.write_all(&auth).await?;
                    let mut auth_resp = [0u8; 2];
                    stream.read_exact(&mut auth_resp).await?;
                    if auth_resp[1] != 0x00 {
                        bail!("SOCKS5 认证失败");
                    }
                } else if method_resp[1] != 0x00 {
                    bail!("SOCKS5 不支持的认证方式: {}", method_resp[1]);
                }

                // CONNECT 请求 (Domain)
                let host_bytes = target_host.as_bytes();
                let mut req = Vec::with_capacity(7 + host_bytes.len());
                req.extend_from_slice(&[0x05, 0x01, 0x00, 0x03, host_bytes.len() as u8]);
                req.extend_from_slice(host_bytes);
                req.extend_from_slice(&target_port.to_be_bytes());
                stream.write_all(&req).await?;

                let mut head = [0u8; 4];
                stream.read_exact(&mut head).await?;
                if head[0] != 5 || head[1] != 0x00 || head[2] != 0 {
                    bail!("SOCKS5 CONNECT 失败，状态码: {}", head[1]);
                }
                match head[3] {
                    0x01 => {
                        let mut skip = [0u8; 6];
                        stream.read_exact(&mut skip).await?;
                    }
                    0x03 => {
                        let mut len = [0u8; 1];
                        stream.read_exact(&mut len).await?;
                        let mut skip = vec![0u8; len[0] as usize + 2];
                        stream.read_exact(&mut skip).await?;
                    }
                    0x04 => {
                        let mut skip = [0u8; 18];
                        stream.read_exact(&mut skip).await?;
                    }
                    _ => bail!("SOCKS5 地址类型异常"),
                }
                Ok(stream)
            }
            UpstreamMode::Socks4 { host, port } => {
                let mut stream = TcpStream::connect((host.as_str(), *port))
                    .await
                    .with_context(|| format!("连接 SOCKS4 上游 {}:{} 失败", host, port))?;
                let mut req = Vec::new();
                req.extend_from_slice(&[0x04, 0x01]);
                req.extend_from_slice(&target_port.to_be_bytes());
                // SOCKS4a: 0.0.0.1 + userid(0) + domain + 0
                req.extend_from_slice(&[0x00, 0x00, 0x00, 0x01, 0x00]);
                req.extend_from_slice(target_host.as_bytes());
                req.push(0x00);
                stream.write_all(&req).await?;

                let mut resp = [0u8; 8];
                stream.read_exact(&mut resp).await?;
                if resp[1] != 0x5a {
                    bail!("SOCKS4a 连接被拒绝，状态码: {}", resp[1]);
                }
                Ok(stream)
            }
        }
    }
}

mod detection;
pub use detection::detect_upstream;

// Automatic adaptation must not probe dormant listeners or fall back to direct
// when the active proxy fails. TLS also rejects listeners that only reply "200".
fn system_route(raw: Option<&str>, self_port: u16) -> Result<UpstreamMode> {
    let Some(value) = raw else { return Ok(UpstreamMode::Direct) };
    let url = Url::parse(value).context("系统代理地址无效")?;
    if !matches!(url.scheme(), "http" | "socks5")
        || !matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"))
        || !url.username().is_empty() || url.password().is_some()
        || !matches!(url.path(), "" | "/") || url.query().is_some() || url.fragment().is_some()
        || url.port_or_known_default().is_none_or(|port| port == 0 || port == self_port)
    {
        bail!("系统代理不可自动串联");
    }
    UpstreamMode::parse(Some(value), "127.0.0.1", self_port)
}

#[derive(Serialize)]
pub struct RouteReport {
    // One-shot IPC only. The UI maps these to active local interfaces then discards them.
    sources: Vec<std::net::IpAddr>,
    client: Option<&'static str>,
}

// With a local proxy, the TCP peer is loopback. Sample OS routing separately,
// without sending UDP data or resolving the destination outside the proxy.
// These samples describe the system, not the proxy application's outbound path.
fn system_sources() -> Vec<std::net::IpAddr> {
    [("0.0.0.0:0", "1.1.1.1:443"), ("[::]:0", "[2606:4700:4700::1111]:443")]
        .into_iter()
        .filter_map(|(bind, peer)| {
            let socket = std::net::UdpSocket::bind(bind).ok()?;
            socket.connect(peer).ok()?;
            Some(socket.local_addr().ok()?.ip())
        })
        .collect()
}

pub async fn check_route(
    raw: Option<&str>,
    self_port: u16,
    details: bool,
    direct_cache: Option<&std::path::Path>,
) -> Result<RouteReport> {
    let mode = system_route(raw, self_port)?;
    let check = async {
        let host = "www.figma.com";
        let tls = crate::proxy::build_tls_connector();
        // For a direct path, match the editor's accelerated DNS choice. An
        // explicit proxy must always prove it works without a direct shortcut.
        let dns = direct_cache.filter(|_| mode.is_direct()).and_then(|cache| {
            crate::netopt::FastDnsMap::new(
                cache, true, None, std::sync::Arc::new(mode.clone()), tls.clone(),
            ).ok()
        });
        let tcp = mode.connect_with_dns(host, 443, dns.as_ref()).await?;
        let local = tcp.local_addr()?.ip();
        tls.connect(rustls::pki_types::ServerName::try_from(host)?, tcp).await?;
        Ok::<_, anyhow::Error>(local)
    };
    let label = async {
        if !details { return None; }
        let port = Url::parse(raw?).ok()?.port_or_known_default()?;
        tokio::time::timeout(Duration::from_millis(1200), detection::active_client(port))
            .await.ok().flatten()
    };
    let (checked, client) = tokio::join!(tokio::time::timeout(Duration::from_secs(6), check), label);
    let local = checked.context("连接 Figma 超时")??;
    let sources = if mode.is_direct() { vec![local] } else if details { system_sources() } else { vec![] };
    Ok(RouteReport { sources, client })
}

#[test]
fn automatic_routes_are_explicit_local_and_never_self() {
    assert!(system_route(None, 8080).unwrap().is_direct());
    for raw in ["http://127.0.0.1:7890", "socks5://[::1]:1080", "http://localhost:6152"] {
        assert!(!system_route(Some(raw), 8080).unwrap().is_direct());
    }
    for raw in ["", "http://127.0.0.1:8080", "http://[::1]:8080", "http://localhost:8080",
                "http://localhost:0", "http://example.invalid:8192", "http://me:p@localhost:88",
                "http://localhost:88/proxy.pac", "ftp://127.0.0.1:9"] {
        assert!(system_route(Some(raw), 8080).is_err(), "{raw}");
    }
}

#[tokio::test]
async fn failed_route_does_not_fall_back() {
    let server = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let endpoint = format!("http://{}", server.local_addr().unwrap());
    tokio::spawn(async move {
        let (mut stream, _) = server.accept().await.unwrap();
        let mut buf = [0; 512];
        let n = stream.read(&mut buf).await.unwrap();
        assert!(buf[..n].starts_with(b"CONNECT www.figma.com:443 "));
        stream.write_all(b"HTTP/1.1 200 OK\r\n\r\n").await.unwrap();
    });
    assert!(check_route(Some(&endpoint), 0, true, None).await.is_err());
}

fn base64_encode(input: &[u8]) -> String {
    const TABLE: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((input.len() + 2) / 3 * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 63) as usize] as char);
        out.push(TABLE[((n >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 { TABLE[((n >> 6) & 63) as usize] as char } else { '=' });
        out.push(if chunk.len() > 2 { TABLE[(n & 63) as usize] as char } else { '=' });
    }
    out
}

// Peek before consuming the header so coalesced tunnel bytes stay on the socket.
async fn read_connect_header(stream: &mut TcpStream) -> Result<()> {
    let mut header = Vec::new();
    let mut buf = [0u8; 4096];
    while header.len() < 32768 {
        let n = stream.peek(&mut buf).await?;
        if n == 0 {
            bail!("HTTP 上游 CONNECT 响应不完整");
        }
        let old = header.len();
        header.extend_from_slice(&buf[..n.min(32768 - old)]);
        let start = old.saturating_sub(3);
        let end = header[start..].windows(4).position(|w| w == b"\r\n\r\n")
            .map(|i| start + i + 4);
        let consume = end.unwrap_or(header.len()) - old;
        stream.read_exact(&mut buf[..consume]).await?;
        if end.is_some() {
            let resp = String::from_utf8_lossy(&header);
            let first = resp.lines().next().unwrap_or("");
            if !first.starts_with("HTTP/1.") || first.split_whitespace().nth(1) != Some("200") {
                bail!("HTTP 上游 CONNECT 握手失败: {}", first);
            }
            return Ok(());
        }
    }
    bail!("HTTP 上游 CONNECT 响应头过大")
}

#[tokio::test]
async fn split_connect_response_preserves_tunnel() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let mut client = TcpStream::connect(listener.local_addr().unwrap()).await.unwrap();
    let (mut server, _) = listener.accept().await.unwrap();
    let send = async {
        for part in [b"HTTP/1.".as_slice(), b"1 200 OK\r\n", b"X-Proxy: ok\r\n\r", b"\nTLS"] {
            server.write_all(part).await.unwrap();
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        server.shutdown().await.unwrap();
    };
    let read = async {
        read_connect_header(&mut client).await.unwrap();
        let mut data = Vec::new();
        client.read_to_end(&mut data).await.unwrap();
        assert_eq!(data, b"TLS");
        assert!(read_connect_header(&mut client).await.is_err());
    };
    tokio::join!(send, read);
}
