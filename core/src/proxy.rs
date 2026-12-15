use crate::ca::CaAuthority;
use crate::enhance::EnhanceEngine;
use crate::lang::RuleEngine;
use crate::netopt::FastDnsMap;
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
    pub enhance: Arc<EnhanceEngine>,
    pub upstream: Arc<UpstreamMode>,
    pub fast_dns: Arc<FastDnsMap>,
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
    mut req: Request<Incoming>,
    state: Arc<ProxyState>,
) -> std::result::Result<BoxResp, hyper::Error> {
    let path = req
        .uri()
        .path_and_query()
        .map(|pq| pq.as_str().to_string())
        .unwrap_or_else(|| "/".to_string());

    // 1. 本地增强虚拟路由（仅在开启前端增强模块时生效）
    if state.enhance.flags().needs_html_injection() && path.starts_with("/__figcn__/") {
        return Ok(handle_enhance_virtual_route(req, &path, &state).await);
    }

    // 2. 汉化语言包拦截
    if let Some(rule) = state.rules.match_path(&path) {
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

    // 3. 中文搜插件（纯代理层改写请求，零 JS 注入）
    if state.enhance.flags().plugin_search {
        if let Some(rewritten) = state.enhance.rewrite_plugin_search_uri(&path).await {
            if let Ok(parsed_uri) = rewritten.parse() {
                *req.uri_mut() = parsed_uri;
            }
        }
    }

    // 4. HTML 导航请求按需注入增强脚本（未开前端增强时完全透传）
    let try_inject_html = state.enhance.flags().needs_html_injection()
        && is_html_navigation_request(&req, &path);
    if try_inject_html {
        req.headers_mut().remove(hyper::header::ACCEPT_ENCODING);
        req.headers_mut().remove(hyper::header::IF_NONE_MATCH);
        req.headers_mut().remove(hyper::header::IF_MODIFIED_SINCE);
    }

    match forward_http_over_upstream(req, TARGET_HOST, 443, true, &state).await {
        Ok(resp) => {
            if try_inject_html {
                Ok(maybe_inject_enhance_script(resp, &path).await)
            } else {
                Ok(resp)
            }
        }
        Err(e) => Ok(text_response(
            StatusCode::BAD_GATEWAY,
            &format!("Figma upstream error: {e}"),
        )),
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
        (&Method::POST, "/__figcn__/state.json") => match req.into_body().collect().await {
            Ok(collected) => match state.enhance.write_user_state(&collected.to_bytes()) {
                Ok(()) => Response::builder()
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

async fn maybe_inject_enhance_script(resp: BoxResp, path: &str) -> BoxResp {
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
    let tag = match &csp_nonce {
        Some(n) => format!(r#"<script nonce="{n}" src="/__figcn__/enhance.js" defer></script>"#),
        None => r#"<script src="/__figcn__/enhance.js" defer></script>"#.to_string(),
    };

    let injected = if let Some(pos) = html.rfind("</head>") {
        let mut s = String::with_capacity(html.len() + tag.len());
        s.push_str(&html[..pos]);
        s.push_str(&tag);
        s.push_str(&html[pos..]);
        s
    } else if let Some(pos) = html.rfind("</body>") {
        let mut s = String::with_capacity(html.len() + tag.len());
        s.push_str(&html[..pos]);
        s.push_str(&tag);
        s.push_str(&html[pos..]);
        s
    } else {
        return Response::from_parts(parts, full_body(bytes));
    };

    // 确保所有 CSP 策略允许同源脚本与内联样式
    let csp_values: Vec<String> = parts
        .headers
        .get_all("content-security-policy")
        .iter()
        .filter_map(|v| v.to_str().ok())
        .map(ensure_csp_allows_self)
        .collect();
    if !csp_values.is_empty() {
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
    let slice = &html[idx..html.len().min(idx + 500)];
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
