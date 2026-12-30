# Bridge 1.0.7 · PNG 图片填充

FigCN 4.2.3 无需重装。在「设置 → AI MCP」点击「更新插件」，关闭并重新运行各文件中的 Bridge，再刷新 AI 客户端工具列表。需要恢复时回退能力包并重开 Bridge。

新增 figma_set_image_fill，接收 nodeId 和 imageBase64（标准 Base64 或 PNG Data URL，解码后最多 4 MiB）。替换节点全部填充，默认 FIT 完整显示，可选 FILL 裁剪铺满。只读模式拒绝写入。共 29 个工具。

macOS 和 Windows 使用同一签名包，沿用协议 1。macOS 已用发布版 4.2.3 内核和模拟 Figma API 验证升级、回退、工具发现和图片填充。尚未验证 Windows 实机更新及两端真实 Figma 渲染、撤销。桌面安装包和 v4.2.3 离线附件保留原版。
