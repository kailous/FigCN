use crate::ca::CaAuthority;
use crate::enhance::EnhanceEngine;
use crate::lang::RuleEngine;
use crate::netopt::FastDnsMap;
use crate::upstream::UpstreamMode;
use anyhow::{Context, Result};
use bytes::Bytes;
use http_body_util::{combinators::BoxBody, BodyExt, Empty, Full};
use hyper::body::Incoming;
use hyper::server::conn::{http1, http2};
use hyper::service::service_fn;
use hyper::{Method, Request, Response, StatusCode};
use hyper_util::rt::{TokioExecutor, TokioIo, TokioTimer};
use rustls::pki_types::ServerName;
use std::sync::Arc;
use std::time::Duration;
use tokio::net::TcpListener;
use tokio::sync::{Mutex, RwLock};
use tokio_rustls::{TlsAcceptor, TlsConnector};

type BoxResp = Response<BoxBody<Bytes, hyper::Error>>;

const TARGET_HOST: &str = "www.figma.com";

pub struct ProxyState {
    pub ca: Arc<CaAuthority>,
    pub rules: Arc<RuleEngine>,
    pub enhance: Arc<EnhanceEngine>,
    pub mcp: Option<Arc<crate::mcp::McpState>>,
    pub upstream: Arc<UpstreamMode>,
    pub fast_dns: Arc<FastDnsMap>,
    pub tls_connector: TlsConnector,
    pub figma_pool: Arc<FigmaUpstreamPool>,
}

pub fn build_tls_connector() -> TlsConnector {
    build_tls_connector_with_alpn(vec![b"http/1.1".to_vec()])
}

pub fn build_h2_tls_connector() -> TlsConnector {
    build_tls_connector_with_alpn(vec![b"h2".to_vec(), b"http/1.1".to_vec()])
}

fn build_tls_connector_with_alpn(alpn_protocols: Vec<Vec<u8>>) -> TlsConnector {
    let mut root_store = rustls::RootCertStore::empty();
    root_store.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    let mut cfg = rustls::ClientConfig::builder()
        .with_root_certificates(root_store)
        .with_no_client_auth();
    cfg.alpn_protocols = alpn_protocols;
    TlsConnector::from(Arc::new(cfg))
}

/// 面向 www.figma.com 的长连接复用池：优先复用单条 HTTP/2 多路复用连接，
/// 避免每个请求重复进行 TCP + TLS 握手；若上游仅支持 HTTP/1.1 则回退到 H1 空闲连接池。
pub struct FigmaUpstreamPool {
    upstream: Arc<UpstreamMode>,
    fast_dns: Arc<FastDnsMap>,
    tls_connector: TlsConnector,
    h2_sender: RwLock<Option<hyper::client::conn::http2::SendRequest<Incoming>>>,
    h2_connect_lock: Mutex<()>,
    h1_idle: Mutex<Vec<hyper::client::conn::http1::SendRequest<Incoming>>>,
}

impl FigmaUpstreamPool {
    pub fn new(upstream: Arc<UpstreamMode>, fast_dns: Arc<FastDnsMap>) -> Self {
        Self {
            upstream,
            fast_dns,
            tls_connector: build_h2_tls_connector(),
            h2_sender: RwLock::new(None),
            h2_connect_lock: Mutex::new(()),
            h1_idle: Mutex::new(Vec::new()),
        }
    }

    pub async fn send_request(&self, mut req: Request<Incoming>) -> Result<BoxResp> {
        // 1. 快路径：直接复用已建立的 HTTP/2 多路复用连接（零握手、无锁并发）
        if let Some(mut sender) = self.get_ready_h2_sender().await {
            prepare_h2_request(&mut req, TARGET_HOST)?;
            match sender.send_request(req).await {
                Ok(resp) => return Ok(resp.map(|b| b.boxed())),
                Err(e) => {
                    if sender.is_closed() {
                        *self.h2_sender.write().await = None;
                    }
                    return Err(e.into());
                }
            }
        }

        // 2. 若之前协商了 HTTP/1.1，尝试复用空闲 Keep-Alive 连接
        if let Some(mut sender) = self.pop_ready_h1_sender().await {
            prepare_h1_request(&mut req)?;
            let resp = sender.send_request(req).await?;
            self.return_h1_sender(sender).await;
            return Ok(resp.map(|b| b.boxed()));
        }

        // 3. 串行化建连：首屏并发 50+ 请求只需 1 次 TCP + TLS + H2 握手
        let connect_guard = self.h2_connect_lock.lock().await;
        if let Some(mut sender) = self.get_ready_h2_sender().await {
            drop(connect_guard);
            prepare_h2_request(&mut req, TARGET_HOST)?;
            match sender.send_request(req).await {
                Ok(resp) => return Ok(resp.map(|b| b.boxed())),
                Err(e) => {
                    if sender.is_closed() {
                        *self.h2_sender.write().await = None;
                    }
                    return Err(e.into());
                }
            }
        }

        let tcp = self
            .upstream
            .connect_with_dns(TARGET_HOST, 443, Some(&self.fast_dns))
            .await?;
        let server_name = ServerName::try_from(TARGET_HOST.to_string())?;
        let tls = self.tls_connector.connect(server_name, tcp).await?;
        let negotiated_h2 = tls.get_ref().1.alpn_protocol() == Some(b"h2");

        if negotiated_h2 {
            let (mut sender, conn) =
                hyper::client::conn::http2::Builder::new(TokioExecutor::new())
                    .timer(TokioTimer::new())
                    .keep_alive_interval(Some(Duration::from_secs(20)))
                    .keep_alive_while_idle(true)
                    .handshake(TokioIo::new(tls))
                    .await?;
            tokio::spawn(async move {
                if let Err(e) = conn.await {
                    let msg = e.to_string().to_lowercase();
                    if !msg.contains("connection closed")
                        && !msg.contains("eof")
                        && !msg.contains("reset")
                    {
                        eprintln!("[FigCN] 上游 H2 连接错误: {msg}");
                    }
                }
            });
            *self.h2_sender.write().await = Some(sender.clone());
            drop(connect_guard);

            prepare_h2_request(&mut req, TARGET_HOST)?;
            let resp = sender.send_request(req).await?;
            Ok(resp.map(|b| b.boxed()))
        } else {
            drop(connect_guard);
            let (mut sender, conn) = hyper::client::conn::http1::Builder::new()
                .preserve_header_case(true)
                .title_case_headers(true)
                .handshake(TokioIo::new(tls))
                .await?;
            tokio::spawn(async move {
                if let Err(e) = conn.await {
                    let msg = e.to_string().to_lowercase();
                    if !msg.contains("connection closed") && !msg.contains("eof") {
                        eprintln!("[FigCN] 上游 TLS 连接错误: {msg}");
                    }
                }
            });
            prepare_h1_request(&mut req)?;
            let resp = sender.send_request(req).await?;
            self.return_h1_sender(sender).await;
            Ok(resp.map(|b| b.boxed()))
        }
    }

    async fn get_ready_h2_sender(&self) -> Option<hyper::client::conn::http2::SendRequest<Incoming>> {
        let guard = self.h2_sender.read().await;
        if let Some(ref s) = *guard {
            if s.is_ready() {
                return Some(s.clone());
            }
        }
        None
    }

    async fn pop_ready_h1_sender(&self) -> Option<hyper::client::conn::http1::SendRequest<Incoming>> {
        let mut pool = self.h1_idle.lock().await;
        while let Some(sender) = pool.pop() {
            if sender.is_ready() {
                return Some(sender);
            }
        }
        None
    }

    async fn return_h1_sender(&self, sender: hyper::client::conn::http1::SendRequest<Incoming>) {
        if sender.is_ready() {
            let mut pool = self.h1_idle.lock().await;
            if pool.len() < 8 {
                pool.push(sender);
            }
        }
    }
}

fn prepare_h1_request(req: &mut Request<Incoming>) -> Result<()> {
    if req.uri().scheme().is_some() {
        let pq = req
            .uri()
            .path_and_query()
            .map(|p| p.as_str())
            .unwrap_or("/");
        *req.uri_mut() = pq.parse()?;
    }
    *req.version_mut() = hyper::Version::HTTP_11;
    if !req.headers().contains_key(hyper::header::HOST) {
        req.headers_mut().insert(
            hyper::header::HOST,
            hyper::header::HeaderValue::from_static(TARGET_HOST),
        );
    }
    Ok(())
}

fn prepare_h2_request(req: &mut Request<Incoming>, host: &str) -> Result<()> {
    let pq = req
        .uri()
        .path_and_query()
        .map(|p| p.as_str())
        .unwrap_or("/");
    *req.uri_mut() = format!("https://{host}{pq}").parse()?;
    *req.version_mut() = hyper::Version::HTTP_2;

    // RFC 9113 §8.2.2: HTTP/2 禁止携带连接级 hop-by-hop 请求头
    let extra_conn_headers: Vec<String> = req
        .headers()
        .get_all(hyper::header::CONNECTION)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|s| s.split(','))
        .map(|t| t.trim().to_ascii_lowercase())
        .filter(|t| !t.is_empty())
        .collect();

    let headers = req.headers_mut();
    for h in extra_conn_headers {
        if let Ok(name) = hyper::header::HeaderName::from_bytes(h.as_bytes()) {
            headers.remove(name);
        }
    }
    headers.remove(hyper::header::CONNECTION);
    headers.remove("keep-alive");
    headers.remove("proxy-connection");
    headers.remove(hyper::header::TRANSFER_ENCODING);
    headers.remove(hyper::header::UPGRADE);
    headers.remove(hyper::header::HOST);
    if let Some(te) = headers.get(hyper::header::TE) {
        if !te
            .to_str()
            .map(|v| v.eq_ignore_ascii_case("trailers"))
            .unwrap_or(false)
        {
            headers.remove(hyper::header::TE);
        }
    }
    Ok(())
}

pub async fn bind_proxy(
    host: &str,
    port: u16,
    auto: bool,
    reserved: Option<u16>,
) -> Result<TcpListener> {
    let addr = format!("{host}:{port}");
    if !auto || reserved != Some(port) {
        match TcpListener::bind(&addr).await {
            Ok(listener) => return Ok(listener),
            Err(e) if auto && e.kind() == std::io::ErrorKind::AddrInUse => {}
            Err(e) => return Err(e).with_context(|| format!("监听地址 {addr} 失败")),
        }
    }
    // Keep the socket open through startup so another process cannot claim it.
    let mut listener = TcpListener::bind((host, 0)).await.context("自动分配代理端口失败")?;
    if Some(listener.local_addr()?.port()) == reserved {
        listener = TcpListener::bind((host, 0)).await.context("避让 MCP 端口失败")?;
    }
    println!("[FigCN] 端口 {port} 已占用或预留，自动切换至 {}", listener.local_addr()?);
    Ok(listener)
}

#[tokio::test]
async fn proxy_port_selection() {
    let host = "127.0.0.1";
    let first = bind_proxy(host, 0, true, None).await.unwrap();
    let port = first.local_addr().unwrap().port();
    assert!(bind_proxy(host, port, false, None).await.is_err());
    let other = bind_proxy(host, port, true, None).await.unwrap();
    assert_ne!(other.local_addr().unwrap().port(), port);
    assert!(bind_proxy(host, port, false, None).await.is_err());
    drop(first);
    let reserved = bind_proxy(host, port, true, Some(port)).await.unwrap();
    assert_ne!(reserved.local_addr().unwrap().port(), port);
    assert_eq!(bind_proxy(host, port, true, None).await.unwrap().local_addr().unwrap().port(), port);
}

pub async fn run_server(listener: TcpListener, state: Arc<ProxyState>) -> Result<()> {
    println!("[FigCN] READY {}", listener.local_addr()?);

    let shutdown = shutdown_signal();
    tokio::pin!(shutdown);

    loop {
        let stream = tokio::select! {
            _ = &mut shutdown => {
                println!("[FigCN] 收到退出信号，代理已停止。");
                return Ok(());
            }
            accepted = listener.accept() => {
                let (stream, _) = accepted?;
                stream
            }
        };

        let state = Arc::clone(&state);
        tokio::spawn(async move {
            let io = TokioIo::new(stream);
            let svc = service_fn(move |req| {
                let state = Arc::clone(&state);
                handle_outer_request(req, state)
            });
            if let Err(err) = http1::Builder::new()
                .preserve_header_case(true)
                .title_case_headers(true)
                .serve_connection(io, svc)
                .with_upgrades()
                .await
            {
                let msg = err.to_string();
                if !msg.contains("connection closed") && !msg.contains("reset by peer") {
                    eprintln!("[FigCN] 连接错误: {msg}");
                }
            }
        });
    }
}

async fn shutdown_signal() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{signal, SignalKind};
        let mut sigterm = signal(SignalKind::terminate()).ok();
        let mut sighup = signal(SignalKind::hangup()).ok();
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {}
            _ = async {
                if let Some(ref mut s) = sigterm { s.recv().await; }
                else { std::future::pending::<()>().await; }
            } => {}
            _ = async {
                if let Some(ref mut s) = sighup { s.recv().await; }
                else { std::future::pending::<()>().await; }
            } => {}
        }
    }
    #[cfg(not(unix))]
    {
        let _ = tokio::signal::ctrl_c().await;
    }
}

async fn handle_outer_request(
    req: Request<Incoming>,
    state: Arc<ProxyState>,
) -> std::result::Result<BoxResp, hyper::Error> {
    if req.method() == Method::CONNECT {
        let authority = req
            .uri()
            .authority()
            .map(|a| a.as_str().to_string())
            .unwrap_or_default();
        let (host, port) = split_host_port(&authority, 443);

        tokio::spawn(async move {
            match hyper::upgrade::on(req).await {
                Ok(upgraded) => {
                    if host.eq_ignore_ascii_case(TARGET_HOST) {
                        if let Err(e) = handle_figma_mitm(upgraded, state).await {
                            let msg = format!("{e:#}").to_lowercase();
                            if !msg.contains("eof")
                                && !msg.contains("reset")
                                && !msg.contains("broken pipe")
                                && !msg.contains("connection closed")
                            {
                                eprintln!("[FigCN] MITM 处理失败 ({host}): {e:#}");
                            }
                        }
                    } else if let Err(e) = tunnel_passthrough(upgraded, &host, port, &state).await {
                        let msg = format!("{e:#}").to_lowercase();
                        if !msg.contains("eof")
                            && !msg.contains("reset")
                            && !msg.contains("broken pipe")
                        {
                            eprintln!("[FigCN] 隧道透传失败 ({host}:{port}): {e:#}");
                        }
                    }
                }
                Err(e) => eprintln!("[FigCN] CONNECT 升级失败: {e}"),
            }
        });

        return Ok(Response::new(empty_body()));
    }

    // 普通 HTTP 代理请求（非 CONNECT）直接转发
    let host = req
        .uri()
        .host()
        .map(|h| h.to_string())
        .or_else(|| {
            req.headers()
                .get(hyper::header::HOST)
                .and_then(|v| v.to_str().ok())
                .map(|s| split_host_port(s, 80).0)
        })
        .unwrap_or_default();
    let port = req.uri().port_u16().unwrap_or(80);

    if host.is_empty() {
        return Ok(text_response(StatusCode::BAD_REQUEST, "Missing Host"));
    }

    match forward_http_over_upstream(req, &host, port, false, &state).await {
        Ok(resp) => Ok(resp),
        Err(e) => Ok(text_response(
            StatusCode::BAD_GATEWAY,
            &format!("Upstream error: {e}"),
        )),
    }
}

async fn tunnel_passthrough(
    upgraded: hyper::upgrade::Upgraded,
    host: &str,
    port: u16,
    state: &ProxyState,
) -> Result<()> {
    let mut outbound = state
        .upstream
        .connect_with_dns(host, port, Some(&state.fast_dns))
        .await?;
    let mut client = TokioIo::new(upgraded);
    tokio::io::copy_bidirectional(&mut client, &mut outbound).await?;
    Ok(())
}

async fn handle_figma_mitm(
    upgraded: hyper::upgrade::Upgraded,
    state: Arc<ProxyState>,
) -> Result<()> {
    let server_cfg = state.ca.server_config_for(TARGET_HOST)?;
    let acceptor = TlsAcceptor::from(server_cfg);
    let tls_stream = acceptor.accept(TokioIo::new(upgraded)).await?;
    let client_is_h2 = tls_stream.get_ref().1.alpn_protocol() == Some(b"h2");

    let svc = service_fn(move |req| {
        let state = Arc::clone(&state);
        handle_figma_https_request(req, state, client_is_h2)
    });

    if client_is_h2 {
        http2::Builder::new(TokioExecutor::new())
            .timer(TokioTimer::new())
            .keep_alive_interval(Some(Duration::from_secs(20)))
            .serve_connection(TokioIo::new(tls_stream), svc)
            .await?;
    } else {
        http1::Builder::new()
            .preserve_header_case(true)
            .title_case_headers(true)
            .serve_connection(TokioIo::new(tls_stream), svc)
            .with_upgrades()
            .await?;
    }
    Ok(())
}

// Probe the same route as the editor without fetching any file or delaying READY.
pub fn check_connection(state: Arc<ProxyState>) {
    tokio::spawn(async move {
        let probe = async {
            let tcp = state.upstream.connect_with_dns(TARGET_HOST, 443, Some(&state.fast_dns)).await?;
            state.tls_connector.connect(ServerName::try_from(TARGET_HOST)?, tcp).await?;
            Ok::<_, anyhow::Error>(())
        };
        if matches!(tokio::time::timeout(Duration::from_secs(6), probe).await, Ok(Ok(()))) {
            println!("[FigCN] CHECK online");
        } else {
            println!("[FigCN] CHECK offline");
        }
    });
}

// One service per process. Ignore delayed UI reports from previous runs.
fn ui_session() -> &'static str {
    static ID: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    ID.get_or_init(|| std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default().as_nanos().to_string())
}

fn ui_report<B>(req: &Request<B>) -> Option<&'static str> {
    if req.method() != Method::POST || req.headers().get("X-FigCN-Session")?.to_str().ok()? != ui_session() {
        return None;
    }
    match req.headers().get("X-FigCN-UI")?.to_str().ok()? {
        "zh" => Some("zh"),
        "en" => Some("en"),
        "unknown" => Some("unknown"),
        _ => None,
    }
}

async fn handle_figma_https_request(
    mut req: Request<Incoming>,
    state: Arc<ProxyState>,
    client_is_h2: bool,
) -> std::result::Result<BoxResp, hyper::Error> {
    let path = req
        .uri()
        .path_and_query()
        .map(|pq| pq.as_str().to_string())
        .unwrap_or_else(|| "/".to_string());

    if req.uri().path() == "/__figcn__/ui" {
        if let Some(language) = ui_report(&req) {
            println!("[FigCN] CHECK {language}");
        }
        return Ok(Response::builder()
            .status(StatusCode::NO_CONTENT)
            .header("X-FigCN-Session", ui_session())
            .header("Cache-Control", "no-store")
            .body(empty_body()).unwrap());
    }
    // 基础汉化独立于可选增强模块。同步加载，避免首屏已创建英文时间格式化器。
    if req.method() == Method::GET && req.uri().path() == "/__figcn__/injection.js" {
        return Ok(Response::builder()
            .status(StatusCode::OK)
            .header("Content-Type", "application/javascript; charset=utf-8")
            .header("Cache-Control", "no-store")
            .body(full_body(state.enhance.injection_js(ui_session()).await))
            .unwrap());
    }
    if state.enhance.flags().needs_html_injection() && path.starts_with("/__figcn__/") {
        return Ok(handle_enhance_virtual_route(req, &path, &state).await);
    }

    // 2. 汉化语言包拦截
    if let Some(rule) = state.rules.match_path(&path) {
        let editor = path.starts_with("/webpack-artifacts/assets/figma_app");
        match state.rules.get_localized_json(rule).await {
            Ok((bytes, source)) => {
                if editor { println!("[FigCN] CHECK served"); }
                println!(
                    "[FigCN] 命中({source}): https://{TARGET_HOST}{path} -> {}",
                    state.rules.remote_url(rule)
                );
                let resp = Response::builder()
                    .status(StatusCode::OK)
                    .header("Content-Type", "application/json; charset=utf-8")
                    .header("Access-Control-Allow-Origin", "*")
                    .header("Cache-Control", "no-cache")
                    .header("X-FigCN-Source", source)
                    .body(full_body(Bytes::from(bytes)))
                    .unwrap();
                return Ok(resp);
            }
            Err(e) => {
                if editor { println!("[FigCN] CHECK unavailable"); }
                let target_url = state.rules.remote_url(rule);
                eprintln!("[FigCN] 获取本地缓存失败({e:#})，回退 307 重定向 -> {target_url}");
                let resp = Response::builder()
                    .status(StatusCode::TEMPORARY_REDIRECT)
                    .header("Location", target_url)
                    .header("Access-Control-Allow-Origin", "*")
                    .header("Cache-Control", "no-cache")
                    .body(empty_body())
                    .unwrap();
                return Ok(resp);
            }
        }
    } else if path.contains(".en.json") {
        if path.starts_with("/webpack-artifacts/assets/figma_app") {
            println!("[FigCN] CHECK unmatched");
        }
        println!("[FigCN] 未命中规则的英文资源: https://{TARGET_HOST}{path}");
    }

    // 3. 中文搜插件的请求改写。列表和卡片由下方增强脚本处理。
    if state.enhance.flags().plugin_search {
        if let Some(rewritten) = state.enhance.rewrite_plugin_search_uri(&path).await {
            if let Ok(parsed_uri) = rewritten.parse() {
                *req.uri_mut() = parsed_uri;
            }
        }
    }

    // 4. HTML 导航注入基础汉化，可选增强按开关加载
    let is_upgrade = is_upgrade_request(&req);
    let try_inject_html = !is_upgrade
        && is_html_navigation_request(&req, &path);
    if try_inject_html {
        req.headers_mut().remove(hyper::header::ACCEPT_ENCODING);
        req.headers_mut().remove(hyper::header::IF_NONE_MATCH);
        req.headers_mut().remove(hyper::header::IF_MODIFIED_SINCE);
    }

    // WebSocket / 协议升级走独立 HTTP/1.1 隧道；常规请求走 HTTP/2 长连接复用池
    let upstream_result = if is_upgrade {
        forward_http_over_upstream(req, TARGET_HOST, 443, true, &state).await
    } else {
        state.figma_pool.send_request(req).await
    };

    let kind = if is_upgrade {
        "WebSocket"
    } else if path.starts_with("/webpack-artifacts/") {
        "前端资源"
    } else if try_inject_html {
        "页面"
    } else {
        "其他请求"
    };
    match upstream_result {
        Ok(mut resp) => {
            if resp.status().is_server_error() || (kind == "前端资源" && resp.status().is_client_error()) {
                eprintln!("[FigCN] 加载异常 {kind} HTTP {}", resp.status().as_u16());
            }
            if !client_is_h2 && resp.version() == hyper::Version::HTTP_2 {
                *resp.version_mut() = hyper::Version::HTTP_11;
            }
            if try_inject_html {
                Ok(maybe_inject_enhance_script(resp, &path, state.enhance.flags().any_enabled()).await)
            } else {
                Ok(resp)
            }
        }
        Err(e) => {
            eprintln!("[FigCN] 加载异常 {kind} 上游连接失败 (502)");
            Ok(text_response(
                StatusCode::BAD_GATEWAY,
                &format!("Figma upstream error: {e}"),
            ))
        }
    }
}

async fn handle_enhance_virtual_route(
    req: Request<Incoming>,
    path: &str,
    state: &ProxyState,
) -> BoxResp {
    let clean_path = path.split('?').next().unwrap_or(path);
    match (req.method(), clean_path) {
        (&Method::GET, "/__figcn__/enhance.js") => Response::builder()
            .status(StatusCode::OK)
            .header("Content-Type", "application/javascript; charset=utf-8")
            .header("Cache-Control", "no-store")
            .body(full_body(state.enhance.enhance_js_bytes()))
            .unwrap(),
        (&Method::GET, "/__figcn__/plugins.json") if state.enhance.flags().plugin_search => {
            let known = path.split_once("?v=").map(|(_, v)| v).unwrap_or("");
            let (version, body) = state.enhance.plugin_payload(known).await;
            Response::builder()
                .status(if body.is_some() { StatusCode::OK } else { StatusCode::NO_CONTENT })
                .header("Content-Type", "application/json; charset=utf-8")
                .header("Cache-Control", "no-store")
                .header("X-FigCN-Version", version)
                .body(full_body(body.unwrap_or_default()))
                .unwrap()
        }
        (&Method::GET, "/__figcn__/updates") => {
            let known = path.split_once("?v=").map(|(_, v)| v).unwrap_or("");
            let revision = state.enhance.wait_for_update(known).await;
            Response::builder()
                .status(StatusCode::OK)
                .header("Content-Type", "text/plain")
                .header("Cache-Control", "no-store")
                .body(full_body(Bytes::from(revision)))
                .unwrap()
        }
        (&Method::GET, "/__figcn__/rules.json") => {
            let payload = state.enhance.rules_payload_json().await;
            Response::builder()
                .status(StatusCode::OK)
                .header("Content-Type", "application/json; charset=utf-8")
                .header("Cache-Control", "no-store")
                .body(full_body(payload))
                .unwrap()
        }
        (&Method::GET, "/__figcn__/state.json") => Response::builder()
            .status(StatusCode::OK)
            .header("Content-Type", "application/json; charset=utf-8")
            .header("Cache-Control", "no-store")
            .body(full_body(state.enhance.read_user_state()))
            .unwrap(),
        (&Method::GET, "/__figcn__/mcp-health") => {
            let payload = match &state.mcp {
                Some(mcp_state) => mcp_state.health_json().await,
                None => serde_json::json!({
                    "ok": true,
                    "enabled": false,
                    "bridgeConnected": false,
                    "bridgeClients": 0,
                }),
            };
            let bytes = serde_json::to_vec(&payload).unwrap_or_else(|_| b"{}".to_vec());
            Response::builder()
                .status(StatusCode::OK)
                .header("Content-Type", "application/json; charset=utf-8")
                .header("Cache-Control", "no-store")
                .body(full_body(Bytes::from(bytes)))
                .unwrap()
        }
        (&Method::POST, "/__figcn__/state.json" | "/__figcn__/state-patch.json") => match req.into_body().collect().await {
            Ok(collected) => match state.enhance.write_user_state(
                &collected.to_bytes(), clean_path == "/__figcn__/state-patch.json"
            ) {
                Ok(false) => text_response(StatusCode::CONFLICT, "请重新加载最新偏好"),
                Ok(true) => Response::builder()
                    .status(StatusCode::OK)
                    .header("Content-Type", "application/json; charset=utf-8")
                    .body(full_body(Bytes::from_static(b"{\"ok\":true}")))
                    .unwrap(),
                Err(e) => text_response(StatusCode::BAD_REQUEST, &format!("Invalid state: {e}")),
            },
            Err(e) => text_response(StatusCode::BAD_REQUEST, &format!("Read body error: {e}")),
        },
        _ => text_response(StatusCode::NOT_FOUND, "Not Found"),
    }
}

fn is_html_navigation_request(req: &Request<Incoming>, path: &str) -> bool {
    if req.method() != Method::GET {
        return false;
    }
    let clean = path.split('?').next().unwrap_or(path);
    if clean.starts_with("/api/")
        || clean.starts_with("/webpack-artifacts/")
        || clean.starts_with("/__figcn__/")
    {
        return false;
    }
    req.headers()
        .get(hyper::header::ACCEPT)
        .and_then(|v| v.to_str().ok())
        .map(|a| a.contains("text/html"))
        .unwrap_or(false)
}

async fn maybe_inject_enhance_script(resp: BoxResp, path: &str, enhance: bool) -> BoxResp {
    if resp.status() != StatusCode::OK {
        return resp;
    }
    let is_html = resp
        .headers()
        .get(hyper::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|ct| ct.to_ascii_lowercase().contains("text/html"))
        .unwrap_or(false);
    if !is_html {
        return resp;
    }
    let is_encoded = resp
        .headers()
        .get(hyper::header::CONTENT_ENCODING)
        .and_then(|v| v.to_str().ok())
        .map(|ce| !ce.trim().is_empty() && !ce.eq_ignore_ascii_case("identity"))
        .unwrap_or(false);
    if is_encoded {
        println!("[FigCN] 跳过注入（响应仍被压缩）: {path}");
        return resp;
    }

    let (mut parts, body) = resp.into_parts();
    let Ok(collected) = body.collect().await else {
        return text_response(StatusCode::BAD_GATEWAY, "Failed to read HTML body");
    };
    let bytes = collected.to_bytes();
    if bytes.len() > 4 * 1024 * 1024 {
        return Response::from_parts(parts, full_body(bytes));
    }

    let Ok(html) = std::str::from_utf8(&bytes) else {
        return Response::from_parts(parts, full_body(bytes));
    };

    // 提取 Figma CSP 中的 script nonce（Figma 启用了 'strict-dynamic' + 'nonce-...'，脚本必须带同源 nonce 才能执行）
    let csp_nonce = extract_csp_nonce(&parts.headers).or_else(|| extract_html_script_nonce(html));
    let nonce = csp_nonce.as_ref().map(|n| format!(r#" nonce="{n}""#)).unwrap_or_default();
    let Some(end) = html.rfind("</head>").or_else(|| html.rfind("</body>")) else {
        return Response::from_parts(parts, full_body(bytes));
    };
    let first = html[..end].find("<script").unwrap_or(end);
    if ["/design/", "/file/", "/board/", "/slides/"].iter().any(|prefix| path.starts_with(prefix)) {
        println!("[FigCN] CHECK editor");
    }
    let mut injected = String::with_capacity(html.len() + 256);
    injected.push_str(&html[..first]);
    injected.push_str(&format!(r#"<script{nonce} src="/__figcn__/injection.js"></script>"#));
    injected.push_str(&html[first..end]);
    if enhance {
        injected.push_str(&format!(r#"<script{nonce} src="/__figcn__/enhance.js" defer></script>"#));
    }
    injected.push_str(&html[end..]);

    // 确保所有 CSP 策略允许同源脚本与内联样式
    let csp_values: Vec<String> = parts
        .headers
        .get_all("content-security-policy")
        .iter()
        .filter_map(|v| v.to_str().ok())
        .map(ensure_csp_allows_self)
        .collect();
    if enhance && !csp_values.is_empty() {
        parts.headers.remove("content-security-policy");
        for v in csp_values {
            if let Ok(hv) = hyper::header::HeaderValue::from_str(&v) {
                parts.headers.append("content-security-policy", hv);
            }
        }
    }

    println!(
        "[FigCN] 已注入增强脚本: https://{TARGET_HOST}{path} (nonce={})",
        csp_nonce.is_some()
    );

    let out_bytes = Bytes::from(injected);
    parts.headers.remove(hyper::header::TRANSFER_ENCODING);
    if let Ok(len_val) = hyper::header::HeaderValue::from_str(&out_bytes.len().to_string()) {
        parts.headers.insert(hyper::header::CONTENT_LENGTH, len_val);
    }
    Response::from_parts(parts, full_body(out_bytes))
}

fn extract_csp_nonce(headers: &hyper::HeaderMap) -> Option<String> {
    for val in headers.get_all("content-security-policy") {
        let Ok(s) = val.to_str() else { continue };
        if let Some(idx) = s.find("'nonce-") {
            let rest = &s[idx + "'nonce-".len()..];
            if let Some(end) = rest.find('\'') {
                let nonce = rest[..end].trim();
                if !nonce.is_empty() && !nonce.contains('"') {
                    return Some(nonce.to_string());
                }
            }
        }
    }
    None
}

fn extract_html_script_nonce(html: &str) -> Option<String> {
    let idx = html.find("<script ")?;
    let slice = html[idx..].split_once('>')?.0;
    let n_idx = slice.find("nonce=\"")?;
    let rest = &slice[n_idx + "nonce=\"".len()..];
    let end = rest.find('"')?;
    let nonce = rest[..end].trim();
    if !nonce.is_empty() {
        Some(nonce.to_string())
    } else {
        None
    }
}

fn ensure_csp_allows_self(csp: &str) -> String {
    // CSP 头可能包含逗号分隔的多条策略（如 Figma），需逐条处理
    csp.split(',')
        .map(|policy| {
            let mut directives: Vec<String> = Vec::new();
            for raw_dir in policy.split(';') {
                let trimmed = raw_dir.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let lower = trimmed.to_ascii_lowercase();
                if (lower.starts_with("script-src ") || lower.starts_with("connect-src "))
                    && !lower.contains("'self'")
                {
                    directives.push(format!("{trimmed} 'self'"));
                } else if lower.starts_with("style-src ") && !lower.contains("'unsafe-inline'") {
                    directives.push(format!("{trimmed} 'unsafe-inline'"));
                } else {
                    directives.push(trimmed.to_string());
                }
            }
            directives.join("; ")
        })
        .collect::<Vec<_>>()
        .join(", ")
}

fn is_upgrade_request(req: &Request<Incoming>) -> bool {
    if !req.headers().contains_key(hyper::header::UPGRADE) {
        return false;
    }
    req.headers()
        .get_all(hyper::header::CONNECTION)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|s| s.split(','))
        .any(|token| token.trim().eq_ignore_ascii_case("upgrade"))
}

fn maybe_bridge_upgrade(
    client_upgrade: Option<hyper::upgrade::OnUpgrade>,
    resp: &mut Response<Incoming>,
) {
    if resp.status() != StatusCode::SWITCHING_PROTOCOLS {
        return;
    }
    let Some(client_on_upgrade) = client_upgrade else {
        return;
    };
    let upstream_on_upgrade = hyper::upgrade::on(resp);
    tokio::spawn(async move {
        match tokio::try_join!(client_on_upgrade, upstream_on_upgrade) {
            Ok((client_io, upstream_io)) => {
                let mut client = TokioIo::new(client_io);
                let mut upstream = TokioIo::new(upstream_io);
                if let Err(e) = tokio::io::copy_bidirectional(&mut client, &mut upstream).await {
                    let msg = e.to_string().to_lowercase();
                    if !msg.contains("eof")
                        && !msg.contains("reset")
                        && !msg.contains("broken pipe")
                        && !msg.contains("connection closed")
                    {
                        eprintln!("[FigCN] WebSocket 隧道转发错误: {e}");
                    }
                }
            }
            Err(e) => {
                let msg = e.to_string().to_lowercase();
                if !msg.contains("closed") && !msg.contains("reset") && !msg.contains("eof") {
                    eprintln!("[FigCN] WebSocket 升级桥接失败: {e}");
                }
            }
        }
    });
}

async fn forward_http_over_upstream(
    mut req: Request<Incoming>,
    host: &str,
    port: u16,
    use_tls: bool,
    state: &ProxyState,
) -> Result<BoxResp> {
    let tcp = state
        .upstream
        .connect_with_dns(host, port, Some(&state.fast_dns))
        .await?;

    // 确保路径为相对路径（透明/HTTPS 转发规范）
    if req.uri().scheme().is_some() {
        let pq = req
            .uri()
            .path_and_query()
            .map(|p| p.as_str())
            .unwrap_or("/");
        *req.uri_mut() = pq.parse()?;
    }

    let client_upgrade = if is_upgrade_request(&req) {
        Some(hyper::upgrade::on(&mut req))
    } else {
        None
    };

    if use_tls {
        let server_name = ServerName::try_from(host.to_string())?;
        let tls = state.tls_connector.connect(server_name, tcp).await?;
        let (mut sender, conn) = hyper::client::conn::http1::Builder::new()
            .preserve_header_case(true)
            .title_case_headers(true)
            .handshake(TokioIo::new(tls))
            .await?;
        tokio::spawn(async move {
            if let Err(e) = conn.with_upgrades().await {
                let msg = e.to_string();
                if !msg.contains("connection closed") {
                    eprintln!("[FigCN] 上游 TLS 连接错误: {msg}");
                }
            }
        });
        let mut resp = sender.send_request(req).await?;
        maybe_bridge_upgrade(client_upgrade, &mut resp);
        Ok(resp.map(|b| b.boxed()))
    } else {
        let (mut sender, conn) = hyper::client::conn::http1::Builder::new()
            .preserve_header_case(true)
            .title_case_headers(true)
            .handshake(TokioIo::new(tcp))
            .await?;
        tokio::spawn(async move {
            let _ = conn.with_upgrades().await;
        });
        let mut resp = sender.send_request(req).await?;
        maybe_bridge_upgrade(client_upgrade, &mut resp);
        Ok(resp.map(|b| b.boxed()))
    }
}

fn split_host_port(authority: &str, default_port: u16) -> (String, u16) {
    if let Some(idx) = authority.rfind(':') {
        if let Ok(port) = authority[idx + 1..].parse::<u16>() {
            let host = authority[..idx].trim_matches(|c| c == '[' || c == ']');
            return (host.to_string(), port);
        }
    }
    (
        authority.trim_matches(|c| c == '[' || c == ']').to_string(),
        default_port,
    )
}

fn empty_body() -> BoxBody<Bytes, hyper::Error> {
    Empty::<Bytes>::new()
        .map_err(|never| match never {})
        .boxed()
}

fn full_body(data: Bytes) -> BoxBody<Bytes, hyper::Error> {
    Full::new(data).map_err(|never| match never {}).boxed()
}

fn text_response(status: StatusCode, msg: &str) -> BoxResp {
    Response::builder()
        .status(status)
        .header("Content-Type", "text/plain; charset=utf-8")
        .body(full_body(Bytes::from(msg.to_string())))
        .unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpStream;

    #[test]
    fn only_current_fixed_ui_reports_are_accepted() {
        let report = |id: &str, value: &str| {
            let request = Request::post("/__figcn__/ui").header("X-FigCN-Session", id)
                .header("X-FigCN-UI", value).body(()).unwrap();
            ui_report(&request)
        };
        assert_eq!(report(ui_session(), "zh"), Some("zh"));
        assert_eq!(report(ui_session(), "en"), Some("en"));
        assert_eq!(report("old", "zh"), None);
        assert_eq!(report(ui_session(), "arbitrary"), None);
    }

    #[tokio::test]
    async fn injects_translation_before_app_even_without_enhancements() {
        for enabled in [false, true] {
            let response = Response::builder()
                .header("content-type", "text/html")
                .body(full_body(Bytes::from_static(
                    br#"<head><script nonce="abc" src="/app.js"></script></head>"#,
                )))
                .unwrap();
            let output = maybe_inject_enhance_script(response, "/design/test", enabled).await;
            let bytes = output.into_body().collect().await.unwrap().to_bytes();
            let html = std::str::from_utf8(&bytes).unwrap();
            assert!(html.starts_with(r#"<head><script nonce="abc" src="/__figcn__/injection.js"></script>"#));
            assert_eq!(html.contains("/__figcn__/enhance.js"), enabled);
        }
    }

    #[tokio::test]
    async fn forwards_http_websocket_upgrade_bidirectionally() {
        let _ = rustls::crypto::ring::default_provider().install_default();

        // 1. Mock upstream echo server supporting HTTP/1.1 Upgrade: websocket
        let upstream_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let upstream_port = upstream_listener.local_addr().unwrap().port();

        tokio::spawn(async move {
            let (stream, _) = upstream_listener.accept().await.unwrap();
            let svc = service_fn(|mut req: Request<Incoming>| async move {
                assert!(is_upgrade_request(&req));
                let on_upgrade = hyper::upgrade::on(&mut req);
                tokio::spawn(async move {
                    let upgraded = on_upgrade.await.unwrap();
                    let mut io = TokioIo::new(upgraded);
                    let mut buf = [0u8; 64];
                    let n = io.read(&mut buf).await.unwrap();
                    let mut reply = b"echo:".to_vec();
                    reply.extend_from_slice(&buf[..n]);
                    io.write_all(&reply).await.unwrap();
                    let _ = io.shutdown().await;
                });
                Ok::<_, hyper::Error>(
                    Response::builder()
                        .status(StatusCode::SWITCHING_PROTOCOLS)
                        .header(hyper::header::CONNECTION, "Upgrade")
                        .header(hyper::header::UPGRADE, "websocket")
                        .header("Sec-WebSocket-Accept", "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=")
                        .body(empty_body())
                        .unwrap(),
                )
            });
            let _ = http1::Builder::new()
                .serve_connection(TokioIo::new(stream), svc)
                .with_upgrades()
                .await;
        });

        // 2. Local proxy forwarding to mock upstream
        let tmp_dir = std::env::temp_dir().join(format!("figcn-ws-test-{}", std::process::id()));
        let ca_dir = tmp_dir.join("ca");
        let cache_dir = tmp_dir.join("cache");
        let upstream_mode = Arc::new(UpstreamMode::Direct);
        let tls_connector = build_tls_connector();
        let state = Arc::new(ProxyState {
            mcp: None,
            ca: Arc::new(CaAuthority::load_or_create(&ca_dir).unwrap()),
            rules: Arc::new(
                RuleEngine::new(
                    cache_dir.clone(),
                    Arc::clone(&upstream_mode),
                    tls_connector.clone(),
                )
                .unwrap(),
            ),
            enhance: Arc::new(
                EnhanceEngine::new(
                    crate::enhance::EnhanceFlags::default(),
                    &tmp_dir,
                    cache_dir.clone(),
                    Arc::clone(&upstream_mode),
                    tls_connector.clone(),
                )
                .unwrap(),
            ),
            upstream: Arc::clone(&upstream_mode),
            fast_dns: Arc::new(FastDnsMap::disabled(
                &cache_dir,
                Arc::clone(&upstream_mode),
                tls_connector.clone(),
            )),
            tls_connector: tls_connector.clone(),
            figma_pool: Arc::new(FigmaUpstreamPool::new(
                Arc::clone(&upstream_mode),
                Arc::new(FastDnsMap::disabled(
                    &cache_dir,
                    upstream_mode,
                    tls_connector,
                )),
            )),
        });

        let proxy_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let proxy_addr = proxy_listener.local_addr().unwrap();
        let proxy_state = Arc::clone(&state);

        tokio::spawn(async move {
            let (stream, _) = proxy_listener.accept().await.unwrap();
            let svc = service_fn(move |req| {
                let st = Arc::clone(&proxy_state);
                async move {
                    Ok::<_, hyper::Error>(
                        forward_http_over_upstream(req, "127.0.0.1", upstream_port, false, &st)
                            .await
                            .unwrap(),
                    )
                }
            });
            let _ = http1::Builder::new()
                .preserve_header_case(true)
                .title_case_headers(true)
                .serve_connection(TokioIo::new(stream), svc)
                .with_upgrades()
                .await;
        });

        // 3. Client sends Upgrade: websocket through the proxy and verifies bidirectional frames
        let client_stream = TcpStream::connect(proxy_addr).await.unwrap();
        let (mut sender, conn) = hyper::client::conn::http1::Builder::new()
            .handshake(TokioIo::new(client_stream))
            .await
            .unwrap();
        tokio::spawn(async move {
            let _ = conn.with_upgrades().await;
        });

        let req = Request::builder()
            .method(Method::GET)
            .uri("/api/multiplayer/test-file")
            .header(hyper::header::HOST, "www.figma.com")
            .header(hyper::header::CONNECTION, "keep-alive, Upgrade")
            .header(hyper::header::UPGRADE, "websocket")
            .header("Sec-WebSocket-Key", "dGhlIHNhbXBsZSBub25jZQ==")
            .header("Sec-WebSocket-Version", "13")
            .body(empty_body())
            .unwrap();

        let mut resp = sender.send_request(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::SWITCHING_PROTOCOLS);

        let upgraded = hyper::upgrade::on(&mut resp).await.unwrap();
        let mut ws_io = TokioIo::new(upgraded);
        ws_io.write_all(b"ping-figma-ws").await.unwrap();
        let mut reply = Vec::new();
        ws_io.read_to_end(&mut reply).await.unwrap();
        assert_eq!(reply, b"echo:ping-figma-ws");

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }
}
