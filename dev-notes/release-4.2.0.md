## MCP 独立更新与 Windows 代理恢复

- macOS（Apple Silicon）和 Windows x64 内置能力包与 Bridge 1.0.1，共 23 个工具。支持单色描边、双色线性渐变、追加阴影与模糊。
- 客户端定期检查已签名的能力包，可手动更新，有历史包时可回退。Bridge 版本或协议不兼容、重复连接时会提示处理。
- Windows 自动模式下，上游连续失败后重新探测，验证通过再切换。切换时连接可能短暂中断。手动指定的上游保持固定，退出时保留其他程序接管的代理设置。

### 升级
停止代理并退出旧版，完整解压对应平台的压缩包。Windows 需要 .NET 8 桌面运行时。打开设置 → AI MCP → 打开目录，首次使用或之前从其他目录导入的用户请在 Figma 中导入此处的 manifest.json。重开 Bridge 并刷新 AI 客户端工具列表。旧版客户端请先升级，再使用新版 Bridge。

### Windows 众测
已做自动化测试，尚未在 Windows 实机验证代理切换及 Figma 联动。请重点试用上游端口变化、断线恢复、退出后系统代理状态和 Bridge 重连。如退出后代理异常，请使用「恢复系统代理」。需要回退时可下载 [v4.1.9](https://github.com/kailous/FigCN/releases/tag/v4.1.9)。

请在 [GitHub Issues](https://github.com/kailous/FigCN/issues) 提供系统和客户端版本、代理模式、复现步骤与脱敏日志，移除用户名、路径、凭据及文件名。
