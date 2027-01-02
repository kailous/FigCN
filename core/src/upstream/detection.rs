use super::*;
use std::collections::HashSet;
use tokio::process::Command;
use tokio::time::timeout;

const COMMON: &[u16] = &[
    7897, 7890, 7891, 6152, 8234, 8235, 7893, 1087, 10809, 10808, 8889, 1080, 8001,
];

fn client(process: &str) -> Option<&'static str> {
    match process.to_ascii_lowercase().as_str() {
        "surge" | "surge-mac" => Some("Surge"),
        "clash" | "clashx" | "clashx pro" | "clash.meta" => Some("Clash"),
        "mihomo" | "verge-mihomo" | "clash-verge" | "clash-verge-service" => Some("Mihomo"),
        "xxyun" => Some("XXYun"),
        "v2ray" | "v2rayn" | "v2rayu" => Some("V2Ray"),
        "xray" => Some("Xray"),
        "sing-box" => Some("sing-box"),
        "shadowsocks" | "ss-local" => Some("Shadowsocks"),
        "shadowrocket" => Some("Shadowrocket"),
        "flclash" | "flclashcore" => Some("FlClash"),
        _ => None,
    }
}

async fn output(mut cmd: Command) -> String {
    cmd.kill_on_drop(true);
    match timeout(Duration::from_secs(3), cmd.output()).await {
        Ok(Ok(out)) => String::from_utf8_lossy(&out.stdout).into_owned(),
        _ => String::new(),
    }
}

#[cfg(any(target_os = "macos", test))]
fn mac_proxies(text: &str) -> Vec<String> {
    let values: std::collections::HashMap<_, _> = text
        .lines()
        .filter_map(|l| l.split_once(':'))
        .map(|(k, v)| (k.trim(), v.trim()))
        .collect();
    let field = |prefix: &str, key: &str| values.get(format!("{prefix}{key}").as_str()).copied();
    ["HTTPS", "HTTP", "SOCKS"]
        .iter()
        .filter_map(|prefix| {
            if field(prefix, "Enable")? != "1" {
                return None;
            }
            let host = field(prefix, "Proxy")?;
            let port = field(prefix, "Port")?.parse::<u16>().ok()?;
            let scheme = if *prefix == "SOCKS" { "socks5" } else { "http" };
            let host = if host.contains(':') && !host.starts_with('[') {
                format!("[{host}]")
            } else {
                host.to_string()
            };
            Some(format!("{scheme}://{host}:{port}"))
        })
        .collect()
}

#[cfg(any(target_os = "windows", test))]
fn win_proxies(text: &str) -> Vec<String> {
    let mut enabled = false;
    let mut server = "";
    for line in text.lines() {
        let mut cols = line.split_whitespace();
        let key = cols.next().unwrap_or_default();
        let kind = cols.next().unwrap_or_default();
        if key.eq_ignore_ascii_case("ProxyEnable") {
            enabled = matches!(cols.next(), Some("0x1" | "1"));
        } else if key.eq_ignore_ascii_case("ProxyServer") && !kind.is_empty() {
            server = line.split_once(kind).unwrap().1.trim();
        }
    }
    if !enabled {
        return vec![];
    }
    let mut out = Vec::new();
    for key in ["https", "http", "", "socks", "socks5"] {
        for entry in server.split(';') {
            let (name, value) = entry.split_once('=').unwrap_or(("", entry));
            let value = value.trim();
            if !name.trim().eq_ignore_ascii_case(key) || value.is_empty() {
                continue;
            }
            let scheme = if key.starts_with("socks") {
                "socks5"
            } else {
                "http"
            };
            out.push(if value.contains("://") {
                value.into()
            } else {
                format!("{scheme}://{value}")
            });
        }
    }
    out
}

type Listener = (&'static str, u16);
fn listeners(text: &str) -> Vec<Listener> {
    let mut name = None;
    let mut result = Vec::new();
    for line in text.lines() {
        if line.starts_with('p') {
            name = None;
        }
        if let Some(process) = line.strip_prefix('c') {
            name = client(process);
        }
        if let (Some(label), Some(addr)) = (name, line.strip_prefix('n')) {
            if let Some(("127.0.0.1" | "*" | "0.0.0.0" | "::", port)) = addr.rsplit_once(':') {
                if let Ok(port) = port.parse::<u16>() {
                    if port != 0 && !result.contains(&(label, port)) {
                        result.push((label, port));
                    }
                }
            }
        }
    }
    result.sort_by_key(|(_, port)| *port);
    result.truncate(24);
    result
}

#[cfg(target_os = "macos")]
async fn environment() -> (Vec<String>, Vec<Listener>) {
    let mut system = Command::new("/usr/sbin/scutil");
    system.arg("--proxy");
    let mut ports = Command::new("/usr/sbin/lsof");
    ports.args(["-nP", "+c", "0", "-iTCP", "-sTCP:LISTEN", "-Fpcn"]);
    let (sys, local) = tokio::join!(output(system), output(ports));
    (mac_proxies(&sys), listeners(&local))
}

#[cfg(target_os = "windows")]
async fn environment() -> (Vec<String>, Vec<Listener>) {
    let mut system = Command::new("reg.exe");
    system.creation_flags(0x08000000).args([
        "query",
        r"HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings",
    ]);
    let mut ports = Command::new("powershell.exe");
    ports.creation_flags(0x08000000).args([
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        r#"
      $names = @{}
      Get-Process | ForEach-Object { $names[$_.Id]=$_.ProcessName }
      Get-NetTCPConnection -State Listen | ForEach-Object {
        'c'+$names[$_.OwningProcess]
        'n'+$_.LocalAddress+':'+$_.LocalPort
      }"#,
    ]);
    let (sys, local) = tokio::join!(output(system), output(ports));
    (win_proxies(&sys), listeners(&local))
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
async fn environment() -> (Vec<String>, Vec<Listener>) {
    (vec![], vec![])
}

// Optional label only. Inspect the selected port; never choose a route by process name.
#[cfg(target_os = "macos")]
pub(super) async fn active_client(port: u16) -> Option<&'static str> {
    let mut cmd = Command::new("/usr/sbin/lsof");
    cmd.args(["-nP", "+c", "0", "-a", &format!("-iTCP:{port}"), "-sTCP:LISTEN", "-Fc"]);
    let text = output(cmd).await;
    unique_client(text.lines().filter_map(|line| line.strip_prefix('c')))
}

#[cfg(target_os = "windows")]
pub(super) async fn active_client(port: u16) -> Option<&'static str> {
    let mut cmd = Command::new("powershell.exe");
    cmd.creation_flags(0x08000000).args([
        "-NoProfile", "-NonInteractive", "-Command",
        &format!("Get-NetTCPConnection -State Listen -LocalPort {port} -ErrorAction SilentlyContinue | ForEach-Object {{ (Get-Process -Id $_.OwningProcess -ErrorAction SilentlyContinue).ProcessName }}"),
    ]);
    unique_client(output(cmd).await.lines())
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub(super) async fn active_client(_: u16) -> Option<&'static str> { None }

fn unique_client<'a>(mut names: impl Iterator<Item = &'a str>) -> Option<&'static str> {
    let first = client(names.next()?)?;
    names.all(|name| client(name) == Some(first)).then_some(first)
}

pub async fn detect_upstream(
    self_host: &str,
    self_port: u16,
    verify: Option<String>,
    previous: Option<String>,
) -> DetectResult {
    let (system, local) = environment().await;
    let mut seen = HashSet::new();
    if let Some(raw) = verify {
        return select(
            self_host,
            self_port,
            vec![("manual", raw)],
            &local,
            &mut seen,
        )
        .await;
    }
    // Avoid contacting auxiliary listeners when the configured proxy works.
    let mut preferred: Vec<_> = system.into_iter().map(|s| ("system", s)).collect();
    if let Some(raw) = previous {
        preferred.push(("previous", raw));
    }
    let first = select(self_host, self_port, preferred, &local, &mut seen).await;
    if !first.upstream.is_empty() {
        return first;
    }
    let mut candidates = Vec::new();
    for scheme in ["http", "socks5"] {
        for port in local.iter().map(|(_, p)| p).chain(COMMON) {
            candidates.push(("probe", format!("{scheme}://127.0.0.1:{port}")));
        }
    }
    let mut result = select(self_host, self_port, candidates, &local, &mut seen).await;
    result.skipped_self |= first.skipped_self;
    result
}

async fn select(
    self_host: &str,
    self_port: u16,
    candidates: Vec<(&'static str, String)>,
    local: &[Listener],
    seen: &mut HashSet<String>,
) -> DetectResult {
    let mut skipped_self = false;
    let mut tasks = Vec::new();
    let manual = candidates.first().is_some_and(|c| c.0 == "manual");
    let mut failure = if manual {
        "手填地址不可用，请检查地址和协议"
    } else {
        "未发现可用代理，请检查代理工具或手动填写"
    };
    for (source, raw) in candidates {
        let Ok(url) = Url::parse(&raw) else { continue };
        let host = url.host_str().unwrap_or_default();
        let port = url.port_or_known_default().unwrap_or(1080);
        if is_same_endpoint(host, port, self_host, self_port)
            || (port == self_port && normalize_loopback(host) == "127.0.0.1")
        {
            skipped_self = true;
            if manual {
                failure = "上游地址与 FigCN 监听端口冲突";
            }
            continue;
        }
        if !seen.insert(url.to_string()) {
            continue;
        }
        let Ok(mode) = UpstreamMode::parse(Some(&raw), self_host, self_port) else {
            continue;
        };
        let label = if normalize_loopback(host) == "127.0.0.1" {
            local
                .iter()
                .find(|(_, p)| *p == port)
                .map(|(name, _)| name.to_string())
        } else {
            None
        };
        if manual {
            failure = "手填代理连接失败，请检查端口、协议或认证";
        }
        tasks.push(tokio::spawn(async move {
            let connected =
                timeout(Duration::from_secs(3), mode.connect("www.figma.com", 443)).await;
            matches!(connected, Ok(Ok(_))).then_some((source, raw, label))
        }));
    }
    // Preserve priority even when a lower-priority connection finishes first.
    for task in tasks {
        if let Ok(Some((source, upstream, client_name))) = task.await {
            return DetectResult {
                upstream,
                source: source.into(),
                client_name,
                skipped_self,
                error: None,
            };
        }
    }
    DetectResult {
        upstream: String::new(),
        source: "none".into(),
        client_name: None,
        skipped_self,
        error: Some(failure.into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    #[test]
    fn label_requires_unambiguous_known_listener() {
        assert_eq!(unique_client(["Surge", "Surge-Mac"].into_iter()), Some("Surge"));
        assert_eq!(unique_client(["Surge", "other"].into_iter()), None);
        assert_eq!(unique_client(["other"].into_iter()), None);
        assert_eq!(unique_client(["Clash", "Mihomo"].into_iter()), None);
    }

    #[test]
    fn reads_both_system_formats_and_known_processes() {
        let mac = "HTTPEnable : 1\nHTTPProxy : localhost\nHTTPPort : 8234\nSOCKSEnable : 1\nSOCKSProxy : 127.0.0.1\nSOCKSPort : 8235";
        let win = " ProxyEnable REG_DWORD 0x1\n ProxyServer REG_SZ socks=127.0.0.1:8235; http=localhost:8234";
        let expected = ["http://localhost:8234", "socks5://127.0.0.1:8235"];
        assert_eq!(mac_proxies(mac), expected);
        assert_eq!(win_proxies(win), expected);
        assert!(win_proxies(&win.replace("0x1", "0x0")).is_empty());
        assert_eq!(
            listeners("p1\ncSurge\nf5\nn*:8234\np2\ncOther\nn*:4000\ncXXYun\nn127.0.0.1:34567"),
            [("Surge", 8234), ("XXYun", 34567)]
        );
    }

    #[tokio::test]
    async fn rejects_self_and_wrong_protocol_then_uses_verified_custom_port() {
        let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = server.local_addr().unwrap().port();
        let task = tokio::spawn(async move {
            for _ in 0..2 {
                let (mut stream, _) = server.accept().await.unwrap();
                let mut buf = [0; 256];
                let n = stream.read(&mut buf).await.unwrap();
                if buf[..n].starts_with(b"CONNECT ") {
                    stream
                        .write_all(b"HTTP/1.1 407 Authentication Required\r\n\r\n")
                        .await
                        .unwrap();
                } else {
                    assert_eq!(&buf[..n], &[5, 1, 0]);
                    stream.write_all(&[5, 0]).await.unwrap();
                    stream.read_exact(&mut buf[..20]).await.unwrap();
                    assert_eq!(&buf[5..18], b"www.figma.com");
                    stream
                        .write_all(&[5, 0, 0, 1, 127, 0, 0, 1, 0, 0])
                        .await
                        .unwrap();
                }
            }
        });
        let socks = format!("socks5://127.0.0.1:{port}");
        let result = select(
            "127.0.0.1",
            8080,
            vec![
                ("system", "http://localhost:8080".into()),
                ("previous", format!("http://127.0.0.1:{port}")),
                ("probe", socks.clone()),
            ],
            &[("Surge", port)],
            &mut HashSet::new(),
        )
        .await;
        assert_eq!(result.upstream, socks);
        assert_eq!(result.client_name.as_deref(), Some("Surge"));
        assert!(result.skipped_self);
        task.await.unwrap();
    }

    #[tokio::test]
    async fn manual_never_falls_back_or_echoes_secrets() {
        let r = select(
            "127.0.0.1",
            8080,
            vec![("manual", "http://user:password@localhost:8080".into())],
            &[],
            &mut HashSet::new(),
        )
        .await;
        assert!(r.upstream.is_empty() && r.skipped_self);
        assert!(!r.error.unwrap().contains("password"));
    }

    #[tokio::test]
    async fn verifies_http_connect_before_accepting_system_setting() {
        let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let raw = format!("http://{}", server.local_addr().unwrap());
        tokio::spawn(async move {
            let (mut stream, _) = server.accept().await.unwrap();
            let mut buf = [0; 256];
            let n = stream.read(&mut buf).await.unwrap();
            assert!(buf[..n].starts_with(b"CONNECT www.figma.com:443 "));
            stream
                .write_all(b"HTTP/1.1 200 Connection established\r\n\r\n")
                .await
                .unwrap();
        });
        let r = select(
            "127.0.0.1",
            8080,
            vec![("system", raw.clone())],
            &[],
            &mut HashSet::new(),
        )
        .await;
        assert_eq!(r.upstream, raw);
    }
}
