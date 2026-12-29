## 多窗口切换活跃文件

macOS（Apple Silicon）和 Windows x64 同步更新，内置 Bridge 和签名能力包 1.0.2。

- 首个连接默认活跃。多个 Bridge 连接同一 FigCN 服务时，在目标窗口点击「设为活跃文件」，其他窗口同步更新。无需关闭其他文件。
- 23 个 MCP 工具默认跟随活跃文件。可通过 figma_get_status 查看各连接及活跃状态，用 bridgeId 固定连续操作的目标。切换只影响后续请求，已发出的操作不会撤回。
- 活跃连接断开后，若仍有其他窗口在线，需重新指定活跃文件。已失效的 ID 不会自动指向其他文件。

### 升级方法

先停止代理并退出旧版，完整解压并启动 FigCN 4.2.1。Windows 需要 .NET 8 桌面运行时。请重新打开各文件中的 Bridge，确认显示 1.0.2，并刷新 AI 客户端工具列表。首次使用或从其他目录导入的用户，请在「设置 → AI MCP → 打开目录」找到 manifest.json 并在 Figma 中导入。

**仅更新 Bridge 无法让 4.2.0 客户端支持活跃文件切换。**

已验证模拟双连接切换与断开保护。真实 Figma 多窗口、浏览器与桌面端并用及 Windows 实机体验欢迎众测。请通过 [GitHub Issues](https://github.com/kailous/FigCN/issues) 提交系统及版本信息、复现步骤和脱敏日志。
