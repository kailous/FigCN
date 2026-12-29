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
use tokio::net::TcpListener;
use tokio::sync::{mpsc, oneshot, RwLock};

pub const DEFAULT_MCP_PORT: u16 = 18456;
const BRIDGE_TIMEOUT_SECS: u64 = 25;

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

pub struct McpState {
    port: u16,
    next_id: AtomicU64,
    /// Legacy MCP SSE 客户端会话 (sessionId -> tx)
    mcp_sse_sessions: DashMap<String, mpsc::UnboundedSender<Bytes>>,
    /// 已连接的 Figma Bridge 插件客户端 (clientId -> tx)
    bridge_clients: DashMap<String, mpsc::UnboundedSender<Bytes>>,
    /// 挂起等待插件结果的调用 (callId -> oneshot)
    pending_calls: DashMap<String, oneshot::Sender<Result<Value, String>>>,
    /// 最近一次插件上报的画布元信息
    bridge_meta: RwLock<BridgeMeta>,
}

impl McpState {
    pub fn new(port: u16) -> Arc<Self> {
        Arc::new(Self {
            port,
            next_id: AtomicU64::new(1),
            mcp_sse_sessions: DashMap::new(),
            bridge_clients: DashMap::new(),
            pending_calls: DashMap::new(),
            bridge_meta: RwLock::new(BridgeMeta::default()),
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

    fn has_bridge(&self) -> bool {
        !self.bridge_clients.is_empty()
    }

    pub async fn health_json(&self) -> Value {
        let meta = self.bridge_meta.read().await.clone();
        json!({
            "ok": true,
            "enabled": true,
            "port": self.port,
            "bridgeConnected": self.has_bridge(),
            "bridgeClients": self.bridge_clients.len(),
            "bridgeInfo": meta,
        })
    }

    async fn invoke_bridge(&self, tool: &str, args: Value) -> Result<Value, String> {
        let sender = self
            .bridge_clients
            .iter()
            .next()
            .map(|e| e.value().clone())
            .ok_or_else(|| {
                "未检测到已连接的 FigCN Bridge 插件。请先在 Figma 桌面端打开「插件 → 开发 → FigCN Bridge」（确保面板显示绿色「已连接」状态）后再试。".to_string()
            })?;

        let call_id = self.gen_id("call");
        let (tx, rx) = oneshot::channel();
        self.pending_calls.insert(call_id.clone(), tx);

        let payload = json!({
            "callId": call_id,
            "tool": tool,
            "args": args,
        });
        let sse_frame = format!("event: command\ndata: {}\n\n", payload);

        if sender.send(Bytes::from(sse_frame)).is_err() {
            self.pending_calls.remove(&call_id);
            return Err("FigCN Bridge 连接已断开，请确认 Figma 中的插件窗口仍处于打开状态。".to_string());
        }

        match tokio::time::timeout(Duration::from_secs(BRIDGE_TIMEOUT_SECS), rx).await {
            Ok(Ok(res)) => res,
            Ok(Err(_)) => {
                self.pending_calls.remove(&call_id);
                Err("等待 FigCN Bridge 响应时通道被关闭。".to_string())
            }
            Err(_) => {
                self.pending_calls.remove(&call_id);
                Err(format!(
                    "调用 {tool} 超时（超过 {BRIDGE_TIMEOUT_SECS} 秒）。请确认 Figma 窗口未卡顿且 FigCN Bridge 插件已连接。"
                ))
            }
        }
    }
}

/// 启动本地原生双协议 MCP Server（仅绑定 127.0.0.1）
pub async fn run_mcp_server_with_state(state: Arc<McpState>) -> Result<()> {
    let addr = format!("127.0.0.1:{}", state.port);
    let listener = TcpListener::bind(&addr).await?;

    println!("[FigCN] MCP 服务已就绪: http://{addr}/mcp (Streamable HTTP) | http://{addr}/sse (SSE)");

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
            let meta = state.bridge_meta.read().await.clone();
            json_response(
                StatusCode::OK,
                &json!({
                    "ok": true,
                    "server": "figcn-mcp",
                    "version": env!("CARGO_PKG_VERSION"),
                    "bridgeConnected": state.has_bridge(),
                    "bridgeClients": state.bridge_clients.len(),
                    "bridgeInfo": meta,
                    "endpoints": {
                        "streamableHttp": format!("http://127.0.0.1:{}/mcp", state.port),
                        "sse": format!("http://127.0.0.1:{}/sse", state.port),
                    }
                }),
            )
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
                    if tx_ping.send(Bytes::from_static(b": keepalive\n\n")).is_err() {
                        break;
                    }
                }
            });
            let body = ChannelBody { rx, on_drop: None }.boxed();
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
            let endpoint_event = format!("event: endpoint\ndata: /messages?sessionId={session_id}\n\n");
            let _ = tx.send(Bytes::from(endpoint_event));
            state.mcp_sse_sessions.insert(session_id.clone(), tx.clone());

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
        (Method::GET, "/bridge/events") => {
            let client_id = state.gen_id("bridge");
            let (tx, rx) = mpsc::unbounded_channel::<Bytes>();
            let _ = tx.send(Bytes::from(format!(
                "event: connected\ndata: {}\n\n",
                json!({ "clientId": client_id, "version": env!("CARGO_PKG_VERSION") })
            )));
            state.bridge_clients.insert(client_id.clone(), tx.clone());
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
                    cleanup_state.bridge_clients.remove(&cleanup_id);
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
                if let Ok(meta) = serde_json::from_value::<BridgeMeta>(val) {
                    *state.bridge_meta.write().await = meta;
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

async fn process_jsonrpc(msg: Value, state: &McpState) -> Option<Value> {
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
                    "tools": { "listChanged": false }
                },
                "serverInfo": {
                    "name": "FigCN-MCP",
                    "version": env!("CARGO_PKG_VERSION")
                },
                "instructions": "FigCN 本地 Figma MCP 服务：支持实时读取当前打开的 Figma 设计稿精简结构、设计变量与截图，也支持在画布中创建画板/文本、批量修改文案和按字符改色。批量替换文本颜色先用 figma_replace_text_color 预览。所有写入操作均支持 Figma 原生撤销。"
            }))
        }
        "ping" => Ok(json!({})),
        "tools/list" => Ok(json!({ "tools": mcp_tools_schema() })),
        "resources/list" => Ok(json!({ "resources": [] })),
        "prompts/list" => Ok(json!({ "prompts": [] })),
        "tools/call" => {
            let tool_name = params
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("");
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

async fn handle_tool_call(tool_name: &str, args: Value, state: &McpState) -> Value {
    if tool_name == "figma_get_status" {
        if !state.has_bridge() {
            return json!({
                "content": [{
                    "type": "text",
                    "text": serde_json::to_string_pretty(&json!({
                        "connected": false,
                        "hint": "请在 Figma 中运行「FigCN Bridge」插件并保持窗口打开"
                    })).unwrap_or_default()
                }],
                "isError": false
            });
        }
    }

    match state.invoke_bridge(tool_name, args).await {
        Ok(data) => {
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

/// 核心读写 MCP 工具定义（针对国产大模型优化了清晰的中文描述）
fn mcp_tools_schema() -> Value {
    let string = json!({"type":"string","minLength":1});
    let boolean = json!({"type":"boolean"});
    let number = json!({"type":"number"});
    let ids = json!({"type":"array","minItems":1,"items":string});
    let scope = json!({"enum":["selection","page"],"default":"selection"});
    let offset = json!({"type":"integer","minimum":0});
    let limit = json!({"type":"integer","minimum":1,"maximum":200});
    let tool = |name: &str, description: &str, properties: Value, required: &[&str]| {
        json!({"name":name,"description":description,"inputSchema":{
            "type":"object","properties":properties,"required":required,"additionalProperties":false
        }})
    };
    let extra = vec![
        tool("figma_find_nodes", "递归查找选区或当前页图层。name 和 text 为子串，nodeType 为大写类型，color 为可见纯色填充 #RRGGBB（含混色文字）。默认排除隐藏层，分页返回 ID。",
            json!({"scope":scope,"name":string,"text":string,"nodeType":string,"color":string,"includeHidden":boolean,"offset":offset,"limit":limit}), &[]),
        tool("figma_audit_styles", "统计选区或当前页的填充色、描边色、字体与字号，按图层去重并给出示例 ID。",
            json!({"scope":scope,"includeHidden":boolean,"offset":offset,"limit":limit}), &[]),
        tool("figma_get_text_runs", "分页读取文本节点的字符区间、字体、字号、行高、字距、颜色与样式 ID。",
            json!({"nodeId":string,"offset":offset,"limit":limit}), &["nodeId"]),
        tool("figma_select_nodes", "选中当前页图层，默认缩放定位。会改变选区。",
            json!({"nodeIds":ids,"zoom":boolean}), &["nodeIds"]),
        tool("figma_batch_rename", "按 ID 批量改图层名，必须提供原名 expectedName。默认预览，dryRun=false 才写入。",
            json!({"dryRun":boolean,"updates":{"type":"array","minItems":1,"items":{"type":"object","properties":{"nodeId":string,"expectedName":{"type":"string"},"name":string},"required":["nodeId","expectedName","name"]}}}), &["updates"]),
        tool("figma_get_components", "按名称搜索本地组件及组件集，默认当前页，allPages=true 加载全文件。传 nodeId 检查组件、变体或实例的来源、属性与可选值。",
            json!({"nodeId":string,"name":string,"allPages":boolean,"offset":offset,"limit":limit}), &[]),
        tool("figma_import_asset", "用已知发布 key 导入组件、组件集或变量到当前文件。返回可用于创建实例或绑定的 ID。",
            json!({"kind":{"enum":["COMPONENT","COMPONENT_SET","VARIABLE"]},"key":string}), &["kind","key"]),
        tool("figma_edit_instance", "create 用 componentId 创建实例（组件集使用默认变体，可指定页面 x/y）；swap 用 instanceId 和 componentId 换源；set 用 instanceId 和 properties 修改属性或变体，保留完整属性名及 # 后缀。",
            json!({"action":{"enum":["create","swap","set"]},"componentId":string,"instanceId":string,"x":number,"y":number,"properties":{"type":"object","additionalProperties":{"type":["boolean","string"]}}}), &["action"]),
        tool("figma_get_library_variables", "列出已启用团队库的变量集合。传 collectionKey 列出库变量及导入 key，支持名称过滤。",
            json!({"collectionKey":string,"name":string,"offset":offset,"limit":limit}), &[]),
        tool("figma_edit_variable", "本地变量操作。createCollection 需 name；addMode 需 collectionId 和 name；create 需 collectionId、name、resolvedType、value；set 需 variableId、value。可指定 modeId，默认集合默认模式。COLOR 传 #RRGGBB 或 #RRGGBBAA，可用 aliasId 代替 value 引用同类型变量。",
            json!({"action":{"enum":["createCollection","addMode","create","set"]},"collectionId":string,"variableId":string,"modeId":string,"name":string,"resolvedType":{"enum":["COLOR","FLOAT","BOOLEAN","STRING"]},"value":{"type":["string","number","boolean"]},"aliasId":string}), &["action"]),
        tool("figma_bind_variable", "给节点绑定变量，unbind=true 解除。fills/strokes 仅支持未绑定样式的纯色，index 默认 0。其他字段按类型绑定。",
            json!({"nodeId":string,"field":{"enum":["fills","strokes","visible","width","height","itemSpacing","paddingLeft","paddingTop","paddingRight","paddingBottom","cornerRadius","opacity","strokeWeight"]},"index":offset,"variableId":string,"unbind":boolean}), &["nodeId","field"]),
        tool("figma_set_variable_mode", "为节点指定变量集合模式，传 modeId，或用 inherit=true 恢复继承。",
            json!({"nodeId":string,"collectionId":string,"modeId":string,"inherit":boolean}), &["nodeId","collectionId"]),
    ];
    let mut tools = json!([
        {
            "name": "figma_get_status",
            "description": "检查 FigCN Bridge 连接状态、当前打开的 Figma 文件名、页面名、选中图层数量以及只读保护状态。",
            "inputSchema": {
                "type": "object",
                "properties": {}
            }
        },
        {
            "name": "figma_get_selection",
            "description": "获取当前 Figma 画布选中图层的精简设计结构树（包含布局、尺寸、自动布局间距/内边距、填充色、描边、圆角、字体与文本内容，已去除冗余字段节省约 90% Token）。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "depth": {
                        "type": "integer",
                        "description": "向下遍历子节点的最大深度，默认 4，最大 8",
                        "default": 4
                    }
                }
            }
        },
        {
            "name": "figma_get_node",
            "description": "根据节点 ID（如 '12:34'）读取任意 Figma 图层的精简结构与子节点详情。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "nodeId": {
                        "type": "string",
                        "description": "目标节点的 ID（如 '12:34'）"
                    },
                    "depth": {
                        "type": "integer",
                        "description": "向下遍历深度，默认 4",
                        "default": 4
                    }
                },
                "required": ["nodeId"]
            }
        },
        {
            "name": "figma_get_page_structure",
            "description": "获取当前 Figma 页面的顶层画板/节点目录大纲（含 ID、名称、类型与宽高），适合先全局定位再按 nodeId 细读。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "depth": {
                        "type": "integer",
                        "description": "大纲层级深度，默认 2",
                        "default": 2
                    }
                }
            }
        },
        {
            "name": "figma_get_variables",
            "description": "分页读取当前 Figma 文件的本地设计变量（Variables）、本地颜色样式与文本样式，用于提取 Design Tokens。",
            "inputSchema": {
                "type": "object",
                "properties": {"offset":offset,"limit":limit,"name":string}
            }
        },
        {
            "name": "figma_export_image",
            "description": "将当前选中图层或指定 nodeId 导出为 PNG 截图（或 SVG 代码），方便多模态模型直观查看设计稿视觉效果。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "nodeId": {
                        "type": "string",
                        "description": "可选，不传则默认导出当前选中的第一个图层"
                    },
                    "format": {
                        "type": "string",
                        "enum": ["PNG", "SVG"],
                        "description": "导出格式，默认 PNG",
                        "default": "PNG"
                    },
                    "scale": {
                        "type": "number",
                        "description": "PNG 导出倍率（1 或 2），默认 1",
                        "default": 1
                    }
                }
            }
        },
        {
            "name": "figma_create_frame",
            "description": "在当前画布或指定父节点中创建一个画板（Frame），支持设置尺寸、位置、背景色、圆角及自动布局（Auto Layout）。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "name": { "type": "string", "description": "画板名称" },
                    "width": { "type": "number", "description": "宽度（px），默认 375" },
                    "height": { "type": "number", "description": "高度（px），默认 200" },
                    "x": { "type": "number", "description": "可选 X 坐标" },
                    "y": { "type": "number", "description": "可选 Y 坐标" },
                    "fill": { "type": "string", "description": "背景填充色 HEX（如 '#FFFFFF' 或 '#1A1D24'）" },
                    "cornerRadius": { "type": "number", "description": "圆角半径（px）" },
                    "layoutMode": {
                        "type": "string",
                        "enum": ["NONE", "HORIZONTAL", "VERTICAL"],
                        "description": "自动布局方向：NONE / HORIZONTAL / VERTICAL"
                    },
                    "itemSpacing": { "type": "number", "description": "自动布局子项间距（px）" },
                    "padding": { "type": "number", "description": "自动布局四边统一内边距（px）" },
                    "parentId": { "type": "string", "description": "可选父节点 ID，不传则创建在当前页面" }
                }
            }
        },
        {
            "name": "figma_create_text",
            "description": "在当前画布或指定父节点中创建文本图层，支持中文内容、字号、颜色与位置。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "text": { "type": "string", "description": "文本内容" },
                    "name": { "type": "string", "description": "可选图层名" },
                    "fontSize": { "type": "number", "description": "字号（px），默认 16" },
                    "color": { "type": "string", "description": "文字颜色 HEX（如 '#111111' 或 '#FFFFFF'）" },
                    "x": { "type": "number", "description": "可选 X 坐标" },
                    "y": { "type": "number", "description": "可选 Y 坐标" },
                    "parentId": { "type": "string", "description": "可选父节点 ID" }
                },
                "required": ["text"]
            }
        },
        {
            "name": "figma_update_node",
            "description": "修改指定节点的属性（名称、文本内容、坐标、宽高、填充色 HEX、文本字符区间颜色 rangeFills、圆角、透明度或可见性）。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "nodeId": { "type": "string", "description": "目标节点 ID" },
                    "name": { "type": "string", "description": "新图层名" },
                    "text": { "type": "string", "description": "若为文本节点，替换为新文字内容" },
                    "x": { "type": "number", "description": "新 X 坐标" },
                    "y": { "type": "number", "description": "新 Y 坐标" },
                    "width": { "type": "number", "description": "新宽度" },
                    "height": { "type": "number", "description": "新高度" },
                    "fill": { "type": "string", "description": "新填充色 HEX（如 '#0D99FF'）" },
                    "rangeFills": {
                        "type": "array", "minItems": 1,
                        "description": "文本区间替换为纯色，UTF-16 下标，含 start 不含 end，区间不可重叠，不与 text 或 fill 同用。混色可读取 text.rangeFills。",
                        "items": {
                            "type": "object",
                            "properties": {
                                "start": {"type":"integer","minimum":0},
                                "end": {"type":"integer","minimum":1},
                                "fill": {"type":"string","description":"#RRGGBB 或 #RRGGBBAA"}
                            },
                            "required": ["start","end","fill"]
                        }
                    },
                    "cornerRadius": { "type": "number", "description": "新圆角半径" },
                    "opacity": { "type": "number", "description": "透明度（0 到 1）" },
                    "visible": { "type": "boolean", "description": "是否可见" }
                },
                "required": ["nodeId"]
            }
        },
        {
            "name": "figma_replace_text_color",
            "description": "按 RGB 批量替换指定文本节点内的单层可见纯色，保留透明度，跳过样式和变量绑定。默认只预览，确认范围后设 dryRun=false 写入。返回匹配区间、实际写入数和失败项。",
            "inputSchema": {
                "type": "object",
                "additionalProperties": false,
                "properties": {
                    "nodeIds": {"type":"array","minItems":1,"items":{"type":"string"},"description":"文本图层 ID 列表，不递归"},
                    "from": {"type":"string","pattern":"^#[0-9A-Fa-f]{6}$"},
                    "to": {"type":"string","pattern":"^#[0-9A-Fa-f]{6}$"},
                    "digitsOnly": {"type":"boolean","default":false,"description":"仅半角及全角数字，不含标点"},
                    "dryRun": {"type":"boolean","default":true}
                },
                "required": ["nodeIds","from","to"]
            }
        },
        {
            "name": "figma_batch_set_text",
            "description": "批量修改多个文本图层的内容，非常适合 AI 批量润色文案、替换真实数据或做多语言翻译。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "updates": {
                        "type": "array",
                        "description": "批量更新列表",
                        "items": {
                            "type": "object",
                            "properties": {
                                "nodeId": { "type": "string", "description": "文本节点 ID" },
                                "text": { "type": "string", "description": "替换后的新文案" }
                            },
                            "required": ["nodeId", "text"]
                        }
                    }
                },
                "required": ["updates"]
            }
        }
    ]);
    tools.as_array_mut().unwrap().extend(extra);
    tools
}

#[cfg(test)]
mod schema_tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn every_tool_has_a_bridge_handler_and_label() {
        let tools = mcp_tools_schema();
        let bridge = include_str!("../../plugin-bridge/code.js");
        let ui = include_str!("../../plugin-bridge/ui.html");
        let mut names = HashSet::new();
        for tool in tools.as_array().unwrap() {
            let name = tool["name"].as_str().unwrap();
            assert!(names.insert(name));
            assert!(bridge.contains(&format!("case '{name}':")), "{name}");
            assert!(ui.contains(&format!("{name}:")), "{name}");
            assert_eq!(tool["inputSchema"]["type"], "object");
            if let Some(required) = tool["inputSchema"]["required"].as_array() {
                for key in required {
                    assert!(tool["inputSchema"]["properties"].get(key.as_str().unwrap()).is_some());
                }
            }
        }
        assert_eq!(names.len(), 23);
    }
}
