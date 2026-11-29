use crate::ca::CaAuthority;
use crate::lang::RuleEngine;
use crate::upstream::UpstreamMode;
use anyhow::{Context, Result};
use bytes::Bytes;
use http_body_util::{combinators::BoxBody, BodyExt, Empty, Full};
use hyper::body::Incoming;
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper::{Method, Request, Response, StatusCode};
use hyper_util::rt::TokioIo;
use rustls::pki_types::ServerName;
use std::sync::Arc;
use tokio::net::TcpListener;
use tokio_rustls::{TlsAcceptor, TlsConnector};

type BoxResp = Response<BoxBody<Bytes, hyper::Error>>;

const TARGET_HOST: &str = "www.figma.com";

pub struct ProxyState {
    pub ca: Arc<CaAuthority>,
    pub rules: Arc<RuleEngine>,
    pub upstream: Arc<UpstreamMode>,
    pub tls_connector: TlsConnector,
}

pub fn build_tls_connector() -> TlsConnector {
    let mut root_store = rustls::RootCertStore::empty();
    root_store.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    let mut cfg = rustls::ClientConfig::builder()
        .with_root_certificates(root_store)
        .with_no_client_auth();
    cfg.alpn_protocols = vec![b"http/1.1".to_vec()];
    TlsConnector::from(Arc::new(cfg))
}

pub async fn run_server(host: &str, port: u16, state: Arc<ProxyState>) -> Result<()> {
    let addr = format!("{host}:{port}");
    let listener = TcpListener::bind(&addr)
        .await
        .with_context(|| format!("监听地址 {addr} 失败"))?;

    println!("[FigCN] READY {addr}");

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
                    } else if let Err(e) = tunnel_passthrough(upgraded, &host, port, &state.upstream).await {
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
    upstream: &UpstreamMode,
) -> Result<()> {
    let mut outbound = upstream.connect(host, port).await?;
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

    let svc = service_fn(move |req| {
        let state = Arc::clone(&state);
        handle_figma_https_request(req, state)
    });

    http1::Builder::new()
        .preserve_header_case(true)
        .title_case_headers(true)
        .serve_connection(TokioIo::new(tls_stream), svc)
        .await?;
    Ok(())
}

async fn handle_figma_https_request(
    req: Request<Incoming>,
    state: Arc<ProxyState>,
) -> std::result::Result<BoxResp, hyper::Error> {
    let path = req
        .uri()
        .path_and_query()
        .map(|pq| pq.as_str())
        .unwrap_or("/");

    if let Some(rule) = state.rules.match_path(path) {
        match state.rules.get_localized_json(rule).await {
            Ok((bytes, source)) => {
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
                    .body(full_body(bytes))
                    .unwrap();
                return Ok(resp);
            }
            Err(e) => {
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
        println!("[FigCN] 未命中规则的英文资源: https://{TARGET_HOST}{path}");
    }

    match forward_http_over_upstream(req, TARGET_HOST, 443, true, &state).await {
        Ok(resp) => Ok(resp),
        Err(e) => Ok(text_response(
            StatusCode::BAD_GATEWAY,
            &format!("Figma upstream error: {e}"),
        )),
    }
}

async fn forward_http_over_upstream(
    mut req: Request<Incoming>,
    host: &str,
    port: u16,
    use_tls: bool,
    state: &ProxyState,
) -> Result<BoxResp> {
    let tcp = state.upstream.connect(host, port).await?;

    // 确保路径为相对路径（透明/HTTPS 转发规范）
    if req.uri().scheme().is_some() {
        let pq = req
            .uri()
            .path_and_query()
            .map(|p| p.as_str())
            .unwrap_or("/");
        *req.uri_mut() = pq.parse()?;
    }

    if use_tls {
        let server_name = ServerName::try_from(host.to_string())?;
        let tls = state.tls_connector.connect(server_name, tcp).await?;
        let (mut sender, conn) = hyper::client::conn::http1::Builder::new()
            .preserve_header_case(true)
            .title_case_headers(true)
            .handshake(TokioIo::new(tls))
            .await?;
        tokio::spawn(async move {
            if let Err(e) = conn.await {
                let msg = e.to_string();
                if !msg.contains("connection closed") {
                    eprintln!("[FigCN] 上游 TLS 连接错误: {msg}");
                }
            }
        });
        let resp = sender.send_request(req).await?;
        Ok(resp.map(|b| b.boxed()))
    } else {
        let (mut sender, conn) = hyper::client::conn::http1::Builder::new()
            .preserve_header_case(true)
            .title_case_headers(true)
            .handshake(TokioIo::new(tcp))
            .await?;
        tokio::spawn(async move {
            let _ = conn.await;
        });
        let resp = sender.send_request(req).await?;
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
