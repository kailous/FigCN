use anyhow::Result;
use bytes::Bytes;
use dashmap::DashMap;
use http_body_util::combinators::BoxBody;
use http_body_util::{BodyExt, Full};
use hyper::body::{Body, Frame, Incoming};
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper::{Method, Request, Response, StatusCode};
use hyper_util::rt::TokioIo;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::convert::Infallible;
use std::pin::Pin;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::Duration;
use std::{collections::BTreeMap, sync::RwLock};
use tokio::net::TcpListener;
use tokio::sync::{mpsc, oneshot};

pub const DEFAULT_MCP_PORT: u16 = 18456;
const BRIDGE_TIMEOUT_SECS: u64 = 25;
const DISCOVERY_TIMEOUT_SECS: u64 = 3;

type RespBody = BoxBody<Bytes, Infallible>;

/// 零依赖 SSE 流式响应体（基于 tokio mpsc）
struct ChannelBody {
    rx: mpsc::UnboundedReceiver<Bytes>,
    on_drop: Option<Box<dyn FnOnce() + Send + Sync>>,
}

impl Drop for ChannelBody {
    fn drop(&mut self) {
        if let Some(cb) = self.on_drop.take() {
            cb();
        }
    }
}

impl Body for ChannelBody {
    type Data = Bytes;
    type Error = Infallible;

    fn poll_frame(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
    ) -> Poll<Option<Result<Frame<Self::Data>, Self::Error>>> {
        match self.rx.poll_recv(cx) {
            Poll::Ready(Some(chunk)) => Poll::Ready(Some(Ok(Frame::data(chunk)))),
            Poll::Ready(None) => Poll::Ready(None),
            Poll::Pending => Poll::Pending,
        }
    }
}

fn full_body(data: impl Into<Bytes>) -> RespBody {
    Full::new(data.into()).boxed()
}

fn with_cors(builder: hyper::http::response::Builder) -> hyper::http::response::Builder {
    builder
        .header("Access-Control-Allow-Origin", "*")
        .header("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
        .header(
            "Access-Control-Allow-Headers",
            "Content-Type, Accept, Mcp-Session-Id, Last-Event-ID",
        )
        .header("Access-Control-Expose-Headers", "Mcp-Session-Id")
}

fn json_response(status: StatusCode, val: &Value) -> Response<RespBody> {
    let body = serde_json::to_vec(val).unwrap_or_else(|_| b"{}".to_vec());
    with_cors(Response::builder())
        .status(status)
        .header("Content-Type", "application/json; charset=utf-8")
        .header("Cache-Control", "no-store")
        .body(full_body(body))
        .unwrap()
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeMeta {
    #[serde(default)]
    pub file_name: String,
    #[serde(default)]
    pub page_name: String,
    #[serde(default)]
    pub selection_count: usize,
    #[serde(default)]
    pub read_only: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BridgeResultPayload {
    call_id: String,
    ok: bool,
    #[serde(default)]
    data: Value,
    #[serde(default)]
    error: Option<String>,
}

struct Bridge {
    active: bool,
    activation_key: String,
    version: String,
    sender: mpsc::UnboundedSender<Bytes>,
    meta: BridgeMeta,
}

// Called under the registry write lock so simultaneous switches have a single SSE order.
fn broadcast_active(clients: &BTreeMap<String, Bridge>) {
    for client in clients.values() {
        let data = json!({"active":client.active,"count":clients.len()});
        let _ = client
            .sender
            .send(Bytes::from(format!("event: active\ndata: {data}\n\n")));
    }
}

pub struct McpState {
    port: u16,
    next_id: AtomicU64,
    /// Legacy MCP SSE 客户端会话 (sessionId -> tx)
    mcp_sse_sessions: DashMap<String, mpsc::UnboundedSender<Bytes>>,
    /// 已连接的 Figma Bridge 插件客户端 (clientId -> tx)
    bridge_clients: RwLock<BTreeMap<String, Bridge>>,
    /// 挂起等待插件结果的调用 (callId -> oneshot)
    pending_calls: DashMap<String, oneshot::Sender<Result<Value, String>>>,
}

impl McpState {
    pub fn new(port: u16) -> Arc<Self> {
        Arc::new(Self {
            port,
            next_id: AtomicU64::new(1),
            mcp_sse_sessions: DashMap::new(),
            bridge_clients: RwLock::default(),
            pending_calls: DashMap::new(),
        })
    }

    fn gen_id(&self, prefix: &str) -> String {
        let seq = self.next_id.fetch_add(1, Ordering::Relaxed);
        let ts = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        format!("{prefix}-{ts:x}-{seq}")
    }

    pub async fn health_json(&self) -> Value {
        let expected = crate::pack::current().version;
        let clients = self.bridge_clients.read().unwrap();
        let count = clients.len();
        let ready = clients.values().filter(|c| c.version == expected).count();
        let active = clients.values().find(|c| c.active && c.version == expected);
        let single = active.or_else(|| clients.values().next().filter(|_| count == 1));
        let running = single.map(|c| c.version.as_str()).unwrap_or_default();
        let status = match count {
            0 => format!("能力包 {expected} · 等待 Bridge"),
            _ if active.is_none() && ready > 0 => "请在目标 Bridge 中设为活跃文件".into(),
            1 if ready == 1 => format!("能力包 {expected} · Bridge {running}"),
            1 => format!("需要 {expected} · Bridge {running}，请更新插件并重新运行"),
            _ if ready == count => {
                format!("能力包 {expected} · {count} 个 Bridge · 已指定活跃文件")
            }
            _ => format!("{ready}/{count} 个 Bridge 可用 · 请更新至 {expected} 并重开"),
        };
        json!({
            "ok": true, "enabled": true, "port": self.port,
            "packVersion":expected, "bridgeVersion":running, "bridgeProtocol":1,
            "versionStatus":status, "bridgeConnected":ready>0,
            "bridgeClients":count,
            "activeBridgeId":clients.iter().find(|(_,c)|c.active).map(|(id,_)|id), "bridgeInfo":active.map(|c|c.meta.clone()).unwrap_or_default()
        })
    }

    // Bridge 1.0.1 的 hello 没有连接标识。通过各自的命令通道查询文件，不能按最后上报者路由。
    async fn list_bridges(self: &Arc<Self>, ids: Vec<String>) -> Value {
        let mut tasks = tokio::task::JoinSet::new();
        for id in ids {
            let state = self.clone();
            tasks.spawn(async move {
                let result = state.invoke_bridge("figma_get_status",json!({"bridgeId":id}),DISCOVERY_TIMEOUT_SECS).await;
                let entry = match result {
                    Ok(data) => json!({"bridgeId":id,"fileName":data["fileName"],"pageName":data["pageName"],
                        "pageId":data["pageId"],"selectionCount":data["selectionCount"],"readOnly":data["readOnly"],
                        "bridgeVersion":data["bridgeVersion"],"connected":true}),
                    Err(error) => json!({"bridgeId":id,"connected":false,"error":error}),
                };
                (id,entry)
            });
        }
        let mut files = BTreeMap::new();
        while let Some(result) = tasks.join_next().await {
            if let Ok((id, entry)) = result {
                files.insert(id, entry);
            }
        }
        let active_id = self
            .bridge_clients
            .read()
            .unwrap()
            .iter()
            .find(|(_, c)| c.active)
            .map(|(id, _)| id.clone());
        for (id, entry) in &mut files {
            entry["active"] = json!(Some(id) == active_id.as_ref());
        }
        json!({"activeBridgeId":active_id,"connected":files.values().any(|v|v["connected"]==true),
            "bridges":files.into_values().collect::<Vec<_>>(),
            "hint":"默认操作活跃文件。如目标不符或无活跃文件，请用户在目标 Bridge 中点击「设为活跃文件」。"})
    }

    async fn invoke_bridge(
        &self,
        tool: &str,
        mut args: Value,
        timeout_secs: u64,
    ) -> Result<Value, String> {
        let pack = crate::pack::current();
        if !pack.tools.iter().any(|t| t["name"] == tool) {
            return Err("能力包不支持该工具".into());
        }
        let target = args
            .as_object_mut()
            .ok_or("工具参数必须为对象")?
            .remove("bridgeId");
        let (id, sender) = {
            let clients = self.bridge_clients.read().unwrap();
            let (id, client) = match target {
                Some(Value::String(id)) if !id.is_empty() => clients
                    .get_key_value(&id)
                    .ok_or("目标 Bridge 已断开或 ID 无效，请重新调用 figma_get_status 确认文件")?,
                Some(_) => return Err("bridgeId 必须为非空字符串".into()),
                None if clients.is_empty() => {
                    return Err("请先在目标文件中打开 FigCN Bridge".into())
                }
                None => clients
                    .iter()
                    .find(|(_, c)| c.active)
                    .ok_or("请在目标 Bridge 中点击「设为活跃文件」")?,
            };
            if tool != "figma_get_status" && !client.active {
                return Err("目标不是活跃文件，请在目标 Bridge 中点击「设为活跃文件」".into());
            }
            if client.version != pack.version {
                return Err(format!(
                    "需要 {} · Bridge {}，请更新插件并重新运行",
                    pack.version, client.version
                ));
            }
            (id.clone(), client.sender.clone())
        };

        let call_id = self.gen_id("call");
        let (tx, rx) = oneshot::channel();
        self.pending_calls.insert(call_id.clone(), tx);

        let payload = json!({
            "packVersion": pack.version,
            "protocol": 1,
            "callId": call_id,
            "tool": tool,
            "args": args,
        });
        let sse_frame = format!("event: command\ndata: {}\n\n", payload);

        if sender.send(Bytes::from(sse_frame)).is_err() {
            self.pending_calls.remove(&call_id);
            return Err(
                "FigCN Bridge 连接已断开，请确认 Figma 中的插件窗口仍处于打开状态。".to_string(),
            );
        }

        match tokio::time::timeout(Duration::from_secs(timeout_secs), rx).await {
            Ok(Ok(res)) => res.map(|mut data| {
                if tool == "figma_get_status" && data.is_object() {
                    if let Ok(meta) = serde_json::from_value::<BridgeMeta>(data.clone()) {
                        if let Some(client) = self.bridge_clients.write().unwrap().get_mut(&id) {
                            client.meta = meta;
                            data["active"] = json!(client.active);
                        }
                    }
                    data["bridgeId"] = json!(id);
                }
                data
            }),
            Ok(Err(_)) => {
                self.pending_calls.remove(&call_id);
                Err("等待 FigCN Bridge 响应时通道被关闭。".to_string())
            }
            Err(_) => {
                self.pending_calls.remove(&call_id);
                Err(format!(
                    "调用 {tool} 超时（超过 {timeout_secs} 秒）。请确认 Figma 窗口未卡顿且 FigCN Bridge 插件已连接。"
                ))
            }
        }
    }
}

/// 启动本地原生双协议 MCP Server（仅绑定 127.0.0.1）
pub async fn run_mcp_server_with_state(state: Arc<McpState>) -> Result<()> {
    let addr = format!("127.0.0.1:{}", state.port);
    let listener = TcpListener::bind(&addr).await?;

    println!(
        "[FigCN] MCP 服务已就绪: http://{addr}/mcp (Streamable HTTP) | http://{addr}/sse (SSE)"
    );

    let monitor = state.clone();
    tokio::spawn(async move {
        let mut version = crate::pack::current().version;
        loop {
            tokio::time::sleep(Duration::from_secs(3)).await;
            let next = crate::pack::current().version;
            if next != version {
                version = next;
                for session in monitor.mcp_sse_sessions.iter() {
                    let _ = session.value().send(Bytes::from_static(b"event: message\ndata: {\"jsonrpc\":\"2.0\",\"method\":\"notifications/tools/list_changed\"}\n\n"));
                }
                for client in monitor.bridge_clients.read().unwrap().values() {
                    let _ = client.sender.send(Bytes::from(format!(
                        "event: version\ndata: {}\n\n",
                        version
                    )));
                }
            }
        }
    });
    loop {
        let (stream, _) = listener.accept().await?;
        let io = TokioIo::new(stream);
        let st = Arc::clone(&state);

        tokio::spawn(async move {
            let service = service_fn(move |req| {
                let st_inner = Arc::clone(&st);
                async move { Ok::<_, Infallible>(handle_request(req, st_inner).await) }
            });
            let _ = http1::Builder::new()
                .keep_alive(true)
                .serve_connection(io, service)
                .await;
        });
    }
}

async fn read_body_json(req: Request<Incoming>) -> Result<Value, String> {
    let collected = req
        .into_body()
        .collect()
        .await
        .map_err(|e| format!("读取请求体失败: {e}"))?;
    let bytes = collected.to_bytes();
    if bytes.is_empty() {
        return Ok(Value::Null);
    }
    serde_json::from_slice(&bytes).map_err(|e| format!("JSON 解析失败: {e}"))
}

fn query_param(query: Option<&str>, key: &str) -> Option<String> {
    let q = query?;
    for pair in q.split('&') {
        let mut it = pair.splitn(2, '=');
        if it.next() == Some(key) {
            return it.next().map(|v| v.to_string());
        }
    }
    None
}

async fn handle_request(req: Request<Incoming>, state: Arc<McpState>) -> Response<RespBody> {
    let method = req.method().clone();
    let path = req.uri().path().to_string();
    let query = req.uri().query().map(|s| s.to_string());
    handle_path(method, &path, query, req, state).await
}

async fn handle_path(
    method: Method,
    path: &str,
    query: Option<String>,
    req: Request<Incoming>,
    state: Arc<McpState>,
) -> Response<RespBody> {
    if method == Method::OPTIONS {
        return with_cors(Response::builder())
            .status(StatusCode::NO_CONTENT)
            .body(full_body(Bytes::new()))
            .unwrap();
    }

    match (method, path) {
        // 健康检查与连接状态（供 macOS/Windows 客户端轮询显示）
        (Method::GET, "/health") | (Method::GET, "/") => {
            let mut health = state.health_json().await;
            health["server"] = json!("figcn-mcp");
            health["version"] = json!(env!("CARGO_PKG_VERSION"));
            health["endpoints"] = json!({
                "streamableHttp":format!("http://127.0.0.1:{}/mcp",state.port),
                "sse":format!("http://127.0.0.1:{}/sse",state.port)
            });
            json_response(StatusCode::OK, &health)
        }

        // ==================== Streamable HTTP MCP (2025-03-26) ====================
        (Method::POST, "/mcp") => {
            let session_id = req
                .headers()
                .get("mcp-session-id")
                .and_then(|v| v.to_str().ok())
                .map(|s| s.to_string())
                .unwrap_or_else(|| state.gen_id("mcp"));

            let msg = match read_body_json(req).await {
                Ok(v) => v,
                Err(e) => {
                    return json_response(
                        StatusCode::BAD_REQUEST,
                        &json!({
                            "jsonrpc": "2.0",
                            "id": Value::Null,
                            "error": { "code": -32700, "message": e }
                        }),
                    );
                }
            };

            match process_jsonrpc(msg, &state).await {
                Some(resp_val) => {
                    let body = serde_json::to_vec(&resp_val).unwrap_or_else(|_| b"{}".to_vec());
                    with_cors(Response::builder())
                        .status(StatusCode::OK)
                        .header("Content-Type", "application/json; charset=utf-8")
                        .header("Cache-Control", "no-store")
                        .header("Mcp-Session-Id", session_id)
                        .body(full_body(body))
                        .unwrap()
                }
                None => with_cors(Response::builder())
                    .status(StatusCode::ACCEPTED)
                    .header("Mcp-Session-Id", session_id)
                    .body(full_body(Bytes::new()))
                    .unwrap(),
            }
        }
        (Method::GET, "/mcp") => {
            let (tx, rx) = mpsc::unbounded_channel::<Bytes>();
            let tx_ping = tx.clone();
            tokio::spawn(async move {
                let mut ticker = tokio::time::interval(Duration::from_secs(20));
                loop {
                    ticker.tick().await;
                    if tx_ping
                        .send(Bytes::from_static(b": keepalive\n\n"))
                        .is_err()
                    {
                        break;
                    }
                }
            });
            let id = state.gen_id("stream");
            state.mcp_sse_sessions.insert(id.clone(), tx);
            let body = ChannelBody {
                rx,
                on_drop: Some(Box::new(move || {
                    state.mcp_sse_sessions.remove(&id);
                })),
            }
            .boxed();
            with_cors(Response::builder())
                .status(StatusCode::OK)
                .header("Content-Type", "text/event-stream; charset=utf-8")
                .header("Cache-Control", "no-cache")
                .header("Connection", "keep-alive")
                .body(body)
                .unwrap()
        }
        (Method::DELETE, "/mcp") => with_cors(Response::builder())
            .status(StatusCode::OK)
            .body(full_body(Bytes::new()))
            .unwrap(),

        // ==================== Legacy HTTP + SSE MCP (2024-11-05，全兼容国产 AI Agent) ====================
        (Method::GET, "/sse") => {
            let session_id = state.gen_id("sse");
            let (tx, rx) = mpsc::unbounded_channel::<Bytes>();
            let endpoint_event =
                format!("event: endpoint\ndata: /messages?sessionId={session_id}\n\n");
            let _ = tx.send(Bytes::from(endpoint_event));
            state
                .mcp_sse_sessions
                .insert(session_id.clone(), tx.clone());

            let tx_ping = tx.clone();
            tokio::spawn(async move {
                let mut ticker = tokio::time::interval(Duration::from_secs(20));
                ticker.tick().await;
                loop {
                    ticker.tick().await;
                    if tx_ping.send(Bytes::from_static(b": ping\n\n")).is_err() {
                        break;
                    }
                }
            });

            let cleanup_state = Arc::clone(&state);
            let cleanup_id = session_id.clone();
            let body = ChannelBody {
                rx,
                on_drop: Some(Box::new(move || {
                    cleanup_state.mcp_sse_sessions.remove(&cleanup_id);
                })),
            }
            .boxed();

            with_cors(Response::builder())
                .status(StatusCode::OK)
                .header("Content-Type", "text/event-stream; charset=utf-8")
                .header("Cache-Control", "no-cache")
                .header("Connection", "keep-alive")
                .body(body)
                .unwrap()
        }
        (Method::POST, "/messages") => {
            let sid = match query_param(query.as_deref(), "sessionId") {
                Some(s) => s,
                None => {
                    return json_response(
                        StatusCode::BAD_REQUEST,
                        &json!({ "error": "missing sessionId" }),
                    );
                }
            };
            let tx = match state.mcp_sse_sessions.get(&sid) {
                Some(entry) => entry.value().clone(),
                None => {
                    return json_response(
                        StatusCode::NOT_FOUND,
                        &json!({ "error": "SSE session not found" }),
                    );
                }
            };

            let msg = match read_body_json(req).await {
                Ok(v) => v,
                Err(e) => {
                    return json_response(StatusCode::BAD_REQUEST, &json!({ "error": e }));
                }
            };

            let st = Arc::clone(&state);
            tokio::spawn(async move {
                if let Some(resp_val) = process_jsonrpc(msg, &st).await {
                    let frame = format!("event: message\ndata: {}\n\n", resp_val);
                    let _ = tx.send(Bytes::from(frame));
                }
            });

            with_cors(Response::builder())
                .status(StatusCode::ACCEPTED)
                .body(full_body(Bytes::from_static(b"Accepted")))
                .unwrap()
        }

        // ==================== Figma Bridge 插件桥接通道 ====================
        (Method::POST, "/bridge/activate") => {
            let Ok(body) = read_body_json(req).await else {
                return json_response(StatusCode::BAD_REQUEST, &json!({"ok":false}));
            };
            let expected = crate::pack::current().version;
            let mut clients = state.bridge_clients.write().unwrap();
            let id = body["clientId"].as_str().unwrap_or_default();
            if !clients
                .get(id)
                .is_some_and(|c| c.version == expected && body["activationKey"] == c.activation_key)
            {
                return json_response(
                    StatusCode::CONFLICT,
                    &json!({"ok":false,"error":"请重连或更新 Bridge"}),
                );
            }
            for (key, client) in clients.iter_mut() {
                client.active = key == id;
            }
            broadcast_active(&clients);
            json_response(StatusCode::OK, &json!({"ok":true}))
        }
        (Method::GET, "/bridge/events") => {
            use ring::rand::{SecureRandom, SystemRandom};
            let mut key = [0u8; 16];
            if SystemRandom::new().fill(&mut key).is_err() {
                return json_response(StatusCode::INTERNAL_SERVER_ERROR, &json!({"ok":false}));
            }
            let activation_key = format!("{:032x}", u128::from_be_bytes(key));
            let client_id = state.gen_id("bridge");
            let params = url::form_urlencoded::parse(query.as_deref().unwrap_or("").as_bytes())
                .into_owned()
                .collect::<std::collections::HashMap<_, _>>();
            let version = match (
                params.get("bridge"),
                params.get("ui"),
                params.get("protocol"),
            ) {
                (Some(code), Some(ui), Some(protocol))
                    if code == ui && protocol == "1" && code.len() < 32 =>
                {
                    code.clone()
                }
                _ => "未知或不兼容".to_string(),
            };
            let (tx, rx) = mpsc::unbounded_channel::<Bytes>();
            let _ = tx.send(Bytes::from(format!(
                "event: connected\ndata: {}\n\n",
                json!({ "packVersion":crate::pack::current().version, "protocol":1, "clientId": client_id, "activationKey":activation_key, "version": env!("CARGO_PKG_VERSION") })
            )));
            {
                let mut clients = state.bridge_clients.write().unwrap();
                let active = clients.is_empty();
                clients.insert(
                    client_id.clone(),
                    Bridge {
                        active,
                        activation_key,
                        version,
                        sender: tx.clone(),
                        meta: BridgeMeta::default(),
                    },
                );
                broadcast_active(&clients);
            }
            println!("[FigCN] MCP 桥接插件已连接 ({client_id})");

            let tx_ping = tx.clone();
            tokio::spawn(async move {
                let mut ticker = tokio::time::interval(Duration::from_secs(15));
                ticker.tick().await;
                loop {
                    ticker.tick().await;
                    if tx_ping.send(Bytes::from_static(b": ping\n\n")).is_err() {
                        break;
                    }
                }
            });

            let cleanup_state = Arc::clone(&state);
            let cleanup_id = client_id.clone();
            let body = ChannelBody {
                rx,
                on_drop: Some(Box::new(move || {
                    let mut clients = cleanup_state.bridge_clients.write().unwrap();
                    clients.remove(&cleanup_id);
                    broadcast_active(&clients);
                    println!("[FigCN] MCP 桥接插件已断开 ({cleanup_id})");
                })),
            }
            .boxed();

            with_cors(Response::builder())
                .status(StatusCode::OK)
                .header("Content-Type", "text/event-stream; charset=utf-8")
                .header("Cache-Control", "no-cache")
                .header("Connection", "keep-alive")
                .body(body)
                .unwrap()
        }
        (Method::POST, "/bridge/hello") => {
            if let Ok(val) = read_body_json(req).await {
                let id = val["clientId"].as_str().unwrap_or_default().to_owned();
                if let Ok(meta) = serde_json::from_value::<BridgeMeta>(val) {
                    let mut clients = state.bridge_clients.write().unwrap();
                    if let Some(c) = clients.get_mut(&id) {
                        c.meta = meta;
                    } else if id.is_empty() && clients.len() == 1 {
                        clients.values_mut().next().unwrap().meta = meta;
                    }
                }
            }
            json_response(StatusCode::OK, &json!({ "ok": true }))
        }
        (Method::POST, "/bridge/result") => {
            let val = match read_body_json(req).await {
                Ok(v) => v,
                Err(e) => return json_response(StatusCode::BAD_REQUEST, &json!({ "error": e })),
            };
            let payload: BridgeResultPayload = match serde_json::from_value(val) {
                Ok(p) => p,
                Err(e) => {
                    return json_response(
                        StatusCode::BAD_REQUEST,
                        &json!({ "error": format!("无效回传格式: {e}") }),
                    );
                }
            };
            if let Some((_, sender)) = state.pending_calls.remove(&payload.call_id) {
                let res = if payload.ok {
                    Ok(payload.data)
                } else {
                    Err(payload
                        .error
                        .unwrap_or_else(|| "FigCN Bridge 执行失败".to_string()))
                };
                let _ = sender.send(res);
            }
            json_response(StatusCode::OK, &json!({ "ok": true }))
        }

        _ => json_response(StatusCode::NOT_FOUND, &json!({ "error": "Not Found" })),
    }
}

// ==================== MCP JSON-RPC 2.0 协议分发 ====================

async fn process_jsonrpc(msg: Value, state: &Arc<McpState>) -> Option<Value> {
    let id = msg.get("id").cloned();
    let method = msg.get("method").and_then(|m| m.as_str()).unwrap_or("");
    let params = msg.get("params").cloned().unwrap_or_else(|| json!({}));

    // 通知类消息（无 id）不需要响应体
    if id.is_none() || method.starts_with("notifications/") {
        return None;
    }
    let id_val = id.unwrap();

    let result = match method {
        "initialize" => {
            let client_ver = params
                .get("protocolVersion")
                .and_then(|v| v.as_str())
                .unwrap_or("2025-03-26");
            Ok(json!({
                "protocolVersion": client_ver,
                "capabilities": {
                    "tools": { "listChanged": true }
                },
                "serverInfo": {
                    "name": "FigCN-MCP",
                    "version": env!("CARGO_PKG_VERSION")
                },
                "instructions": "FigCN 本地 Figma MCP 服务：支持实时读取当前打开的 Figma 设计稿精简结构、设计变量与截图，也支持在画布中创建画板/文本、批量修改文案和按字符改色。批量替换文本颜色先用 figma_replace_text_color 预览。默认读写用户指定的活跃文件。操作前用 figma_get_status 确认，连续操作可用 bridgeId 锁定目标。所有写入操作均支持 Figma 原生撤销。"
            }))
        }
        "ping" => Ok(json!({})),
        "tools/list" => {
            let mut tools = crate::pack::current().tools;
            for tool in &mut tools {
                tool["inputSchema"]["properties"]["bridgeId"] = json!({"type":"string","minLength":1,
                    "description":"可选。默认使用活跃文件，指定 bridgeId 可防止操作中途切换目标。"});
                if tool["name"] == "figma_get_status" {
                    tool["description"]=json!("无参数列出所有 Bridge 的文件、页面、选区数量和 bridgeId。active 表示活跃文件，传入 ID 可查看单个文件详情。");
                }
            }
            Ok(json!({"tools":tools}))
        }
        "resources/list" => Ok(json!({ "resources": [] })),
        "prompts/list" => Ok(json!({ "prompts": [] })),
        "tools/call" => {
            let tool_name = params.get("name").and_then(|v| v.as_str()).unwrap_or("");
            let args = params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));
            Ok(handle_tool_call(tool_name, args, state).await)
        }
        _ => Err((-32601, format!("不支持的 MCP 方法: {method}"))),
    };

    Some(match result {
        Ok(res) => json!({
            "jsonrpc": "2.0",
            "id": id_val,
            "result": res
        }),
        Err((code, message)) => json!({
            "jsonrpc": "2.0",
            "id": id_val,
            "error": { "code": code, "message": message }
        }),
    })
}

async fn handle_tool_call(tool_name: &str, args: Value, state: &Arc<McpState>) -> Value {
    let result = if tool_name == "figma_get_status" && args.get("bridgeId").is_none() {
        let expected = crate::pack::current().version;
        let (ids, compatible) = {
            let clients = state.bridge_clients.read().unwrap();
            (
                clients.keys().cloned().collect::<Vec<_>>(),
                clients.values().any(|c| c.version == expected),
            )
        };
        match ids.len() {
            0 | 1 if !compatible => {
                let health = state.health_json().await;
                Ok(
                    json!({"connected":false,"hint":health["versionStatus"],"bridgeVersion":health["bridgeVersion"]}),
                )
            }
            1 => {
                state
                    .invoke_bridge(tool_name, json!({"bridgeId":ids[0]}), BRIDGE_TIMEOUT_SECS)
                    .await
            }
            _ => Ok(state.list_bridges(ids).await),
        }
    } else {
        state
            .invoke_bridge(tool_name, args, BRIDGE_TIMEOUT_SECS)
            .await
    };
    match result {
        Ok(mut data) => {
            if tool_name == "figma_get_status" && data.is_object() {
                data["coreVersion"] = json!(env!("CARGO_PKG_VERSION"));
                data["packVersion"] = json!(crate::pack::current().version);
            }
            // 特殊处理截图导出：返回标准 MCP image 内容块，方便多模态大模型直接看图
            if tool_name == "figma_export_image" {
                if let (Some(base64), Some(mime)) = (
                    data.get("base64").and_then(|v| v.as_str()),
                    data.get("mimeType").and_then(|v| v.as_str()),
                ) {
                    if mime.starts_with("image/") && mime != "image/svg+xml" {
                        let meta_text = serde_json::to_string_pretty(&json!({
                            "nodeId": data.get("nodeId"),
                            "name": data.get("name"),
                            "width": data.get("width"),
                            "height": data.get("height"),
                            "format": data.get("format"),
                        }))
                        .unwrap_or_default();
                        return json!({
                            "content": [
                                { "type": "image", "data": base64, "mimeType": mime },
                                { "type": "text", "text": meta_text }
                            ],
                            "isError": false
                        });
                    }
                }
            }

            let text = serde_json::to_string_pretty(&data).unwrap_or_else(|_| data.to_string());
            json!({
                "content": [{ "type": "text", "text": text }],
                "isError": false
            })
        }
        Err(err_msg) => json!({
            "content": [{ "type": "text", "text": err_msg }],
            "isError": true
        }),
    }
}

#[cfg(test)]
mod schema_tests {
    use super::*;
    use std::collections::HashSet;

    #[tokio::test]
    async fn discovery_isolates_outdated_and_unresponsive_bridges() {
        let state = McpState::new(0);
        let version = crate::pack::current().version;
        let connect = |id: &str, version: &str| {
            let (sender, rx) = mpsc::unbounded_channel();
            state.bridge_clients.write().unwrap().insert(
                id.into(),
                Bridge {
                    sender,
                    active: false,
                    activation_key: String::new(),
                    version: version.into(),
                    meta: BridgeMeta::default(),
                },
            );
            rx
        };
        let mut live = connect("a", &version);
        let mut old = connect("b", "0.0.1");
        let _silent = connect("c", &version);
        let respond = async {
            let frame = live.recv().await.unwrap();
            let cmd: Value = serde_json::from_str(
                std::str::from_utf8(&frame)
                    .unwrap()
                    .split_once("data: ")
                    .unwrap()
                    .1,
            )
            .unwrap();
            assert_eq!(cmd["tool"], "figma_get_status");
            let (_, tx) = state
                .pending_calls
                .remove(cmd["callId"].as_str().unwrap())
                .unwrap();
            tx.send(Ok(json!({"fileName":"R1","readOnly":true})))
                .unwrap();
        };
        let (result, ()) = tokio::join!(
            handle_tool_call("figma_get_status", json!({}), &state),
            respond
        );
        let status: Value =
            serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap();
        let files = &status["bridges"];
        assert_eq!(status["connected"], true);
        assert_eq!(files[0]["fileName"], "R1");
        assert_eq!(files[0]["readOnly"], true);
        assert!(files[1]["error"].as_str().unwrap().contains("更新"));
        assert!(files[2]["error"].as_str().unwrap().contains("超时"));
        assert!(state.pending_calls.is_empty());
        for args in [
            json!({}),
            json!({"bridgeId":"b"}),
            json!({"bridgeId":"unknown"}),
        ] {
            assert!(state
                .invoke_bridge("figma_update_node", args, 1)
                .await
                .is_err());
        }
        assert!(old.try_recv().is_err() && live.try_recv().is_err());
    }

    #[test]
    fn every_tool_has_a_bridge_handler_and_label() {
        let tools: Vec<Value> =
            serde_json::from_str(include_str!("../../mcp/plugin-bridge/tools.json")).unwrap();
        let bridge = include_str!("../../mcp/plugin-bridge/code.js");
        let ui = include_str!("../../mcp/plugin-bridge/ui.html");
        let mut names = HashSet::new();
        for tool in &tools {
            let name = tool["name"].as_str().unwrap();
            assert!(names.insert(name));
            assert!(bridge.contains(&format!("case '{name}':")), "{name}");
            assert!(ui.contains(&format!("{name}:")), "{name}");
            assert_eq!(tool["inputSchema"]["type"], "object");
            if let Some(required) = tool["inputSchema"]["required"].as_array() {
                for key in required {
                    assert!(tool["inputSchema"]["properties"]
                        .get(key.as_str().unwrap())
                        .is_some());
                }
            }
        }
        assert!(!names.is_empty());
    }
}
