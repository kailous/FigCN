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

                let mut buf = [0u8; 4096];
                let n = stream.read(&mut buf).await?;
                let resp = String::from_utf8_lossy(&buf[..n]);
                let first_line = resp.lines().next().unwrap_or("");
                if !first_line.contains(" 200") {
                    bail!("HTTP 上游 CONNECT 握手失败: {}", first_line);
                }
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
                if head[1] != 0x00 {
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
                    _ => {}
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

pub async fn detect_upstream(self_host: &str, self_port: u16) -> DetectResult {
    let mut skipped_self = false;

    // 1. 先检查系统代理（macOS scutil / Windows 注册表）
    #[cfg(target_os = "macos")]
    {
        if let Ok(Some(candidate)) = read_macos_system_proxy().await {
            if let Ok(url) = Url::parse(&candidate) {
                let h = url.host_str().unwrap_or("");
                let p = url.port().unwrap_or(80);
                if is_same_endpoint(h, p, self_host, self_port) {
                    skipped_self = true;
                } else {
                    return DetectResult {
                        upstream: candidate,
                        source: "system".to_string(),
                        client_name: None,
                        skipped_self,
                        error: None,
                    };
                }
            }
        }
    }

    #[cfg(target_os = "windows")]
    {
        if let Ok(Some(candidate)) = read_windows_system_proxy().await {
            if let Ok(url) = Url::parse(&candidate) {
                let h = url.host_str().unwrap_or("");
                let p = url.port().unwrap_or(80);
                if is_same_endpoint(h, p, self_host, self_port) {
                    skipped_self = true;
                } else {
                    return DetectResult {
                        upstream: candidate,
                        source: "system".to_string(),
                        client_name: None,
                        skipped_self,
                        error: None,
                    };
                }
            }
        }
    }

    // 2. 并发探测常见本地代理端口与工具名称（自动跳过自身监听端口）
    let candidates: &[(&str, &str, u16)] = &[
        ("Clash Verge Rev", "127.0.0.1", 7897),
        ("Clash", "127.0.0.1", 7890),
        ("Clash 混合", "127.0.0.1", 7891),
        ("Surge", "127.0.0.1", 6152),
        ("Quantumult X", "127.0.0.1", 7893),
        ("Shadowsocks", "127.0.0.1", 1087),
        ("V2RayN/V2RayU", "127.0.0.1", 10809),
        ("HTTP 代理", "127.0.0.1", 8889),
        ("SOCKS/HTTP 代理", "127.0.0.1", 1080),
        ("本地代理", "127.0.0.1", 8001),
    ];

    let mut handles = Vec::new();
    for &(name, h, p) in candidates {
        if is_same_endpoint(h, p, self_host, self_port) {
            skipped_self = true;
            continue;
        }
        handles.push(tokio::spawn(async move {
            let ok = probe_http_proxy(h, p).await;
            if ok {
                Some((name.to_string(), format!("http://{h}:{p}")))
            } else {
                None
            }
        }));
    }

    for h in handles {
        if let Ok(Some((name, found))) = h.await {
            return DetectResult {
                upstream: found,
                source: "probe".to_string(),
                client_name: Some(name),
                skipped_self,
                error: None,
            };
        }
    }

    DetectResult {
        upstream: String::new(),
        source: "none".to_string(),
        client_name: None,
        skipped_self,
        error: None,
    }
}

async fn probe_http_proxy(host: &str, port: u16) -> bool {
    let addr: SocketAddr = match format!("{host}:{port}").parse() {
        Ok(a) => a,
        Err(_) => return false,
    };
    let fut = async {
        let mut stream = TcpStream::connect(addr).await.ok()?;
        stream
            .write_all(b"CONNECT www.figma.com:443 HTTP/1.1\r\nHost: www.figma.com:443\r\n\r\n")
            .await
            .ok()?;
        let mut buf = [0u8; 256];
        let n = stream.read(&mut buf).await.ok()?;
        let text = String::from_utf8_lossy(&buf[..n]);
        Some(text.starts_with("HTTP/1.") && text.contains(" 200"))
    };
    tokio::time::timeout(Duration::from_millis(1000), fut)
        .await
        .ok()
        .flatten()
        .unwrap_or(false)
}

#[cfg(target_os = "macos")]
async fn read_macos_system_proxy() -> Result<Option<String>> {
    let output = tokio::process::Command::new("scutil")
        .arg("--proxy")
        .output()
        .await?;
    let stdout = String::from_utf8_lossy(&output.stdout);
    let mut http_on = false;
    let mut http_host = String::new();
    let mut http_port: Option<u16> = None;
    let mut https_on = false;
    let mut https_host = String::new();
    let mut https_port: Option<u16> = None;

    for line in stdout.lines() {
        let parts: Vec<&str> = line.splitn(2, ':').collect();
        if parts.len() != 2 {
            continue;
        }
        let k = parts[0].trim();
        let v = parts[1].trim();
        match k {
            "HTTPEnable" => http_on = v == "1",
            "HTTPProxy" => http_host = v.to_string(),
            "HTTPPort" => http_port = v.parse().ok(),
            "HTTPSEnable" => https_on = v == "1",
            "HTTPSProxy" => https_host = v.to_string(),
            "HTTPSPort" => https_port = v.parse().ok(),
            _ => {}
        }
    }

    if https_on && !https_host.is_empty() {
        if let Some(p) = https_port {
            return Ok(Some(format!("http://{}:{}", https_host, p)));
        }
    }
    if http_on && !http_host.is_empty() {
        if let Some(p) = http_port {
            return Ok(Some(format!("http://{}:{}", http_host, p)));
        }
    }
    Ok(None)
}

#[cfg(target_os = "windows")]
async fn read_windows_system_proxy() -> Result<Option<String>> {
    let output = tokio::process::Command::new("reg")
        .args([
            "query",
            r"HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings",
        ])
        .output()
        .await?;
    let stdout = String::from_utf8_lossy(&output.stdout);
    let mut proxy_enable = false;
    let mut proxy_server = String::new();

    for line in stdout.lines() {
        let trimmed = line.trim();
        let lower = trimmed.to_ascii_lowercase();
        if lower.starts_with("proxyenable") {
            if let Some(val) = trimmed.split_whitespace().last() {
                proxy_enable = val.eq_ignore_ascii_case("0x1") || val == "1";
            }
        } else if lower.starts_with("proxyserver") {
            if let Some(val) = trimmed.split_whitespace().last() {
                proxy_server = val.to_string();
            }
        }
    }

    if !proxy_enable || proxy_server.is_empty() {
        return Ok(None);
    }

    let mut fallback = None;
    let mut http_val = None;
    let mut https_val = None;
    for seg in proxy_server.split(';').map(str::trim).filter(|s| !s.is_empty()) {
        if let Some((k, v)) = seg.split_once('=') {
            let kl = k.trim().to_ascii_lowercase();
            let vr = v.trim().to_string();
            if kl == "https" {
                https_val = Some(vr);
            } else if kl == "http" {
                http_val = Some(vr);
            }
        } else if fallback.is_none() {
            fallback = Some(seg.to_string());
        }
    }

    let picked = https_val.or(http_val).or(fallback);
    Ok(picked.map(|p| {
        if p.contains("://") {
            p
        } else {
            format!("http://{p}")
        }
    }))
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
