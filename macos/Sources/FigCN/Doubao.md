请在豆包的本地工作模式下，直接通过本机的 FigCN MCP 验证 Figma 连接。这次只检查连接，不修改设计稿，不安装正式连接器，也不改客户端配置。

请使用你已有的本地工具，向 http://127.0.0.1:{{port}}/mcp 发送 Streamable HTTP 请求。只访问这个本机地址，不把文件或连接信息发到第三方服务。如果当前模式无法访问本机，请如实说明，提示我切换到支持本地工作的模式。

用 MCP 的 JSON-RPC 2.0 协议依次执行 initialize、notifications/initialized 和 tools/list，再通过 tools/call 调用 figma_get_status，参数为 {}。保留服务返回的会话 ID。若有多个文件需要选择，先用 figma_list_files 列出候选并询问我，确认目标后再验证。

只有 figma_get_status 成功返回当前文件信息，才报告已连接，并列出文件名、页面名及可用的只读状态。仅能访问服务或列出工具时，不能判定 Figma 已连接。服务不可达请提醒我在 FigCN 启用 AI MCP 并启动汉化服务。Bridge 未连接请提醒我在目标 Figma 文件内运行 FigCN Bridge 并保持打开。请报告实际结果，不要编造成功信息。
