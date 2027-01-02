# FigCN · Figma 中文界面与 AI 协作助手

FigCN 是一款免费的开源工具，让 Figma 官方桌面端和网页版显示中文。用中文搜插件、看卡片简介，用中文或拼音找字体，把常用插件固定在画布旁，还可以让 AI 助手检查选中图层的配色、修改文案。

**只想用中文界面？** 安装 FigCN 并开启汉化即可，无需配置 AI 或导入插件。

[官网](https://figcn.rainforest.org.cn/) · [使用帮助](https://figcn.rainforest.org.cn/help.html) · [更新记录](https://figcn.rainforest.org.cn/changelog.html) · [社区与漏译反馈](https://figcn.rainforest.org.cn/community.html) · [GitHub Releases](https://github.com/kailous/FigCN/releases)

## 下载

Intel Mac 从 4.2.5 升级时，请[手动下载 Intel 版](https://figcn.rainforest.org.cn/#intelDownloadBtn)。旧版自动更新可能下载 Apple Silicon 安装包。4.2.6 起会按架构选择更新包。

**[FigCN 4.2.6](https://github.com/kailous/FigCN/releases/tag/v4.2.6)** 内置 Bridge 1.1.1，提供 [67 个 MCP 工具与示例](https://figcn.rainforest.org.cn/mcp.html)。支持批量操作、图片和 SVG 导入、富文本、自动布局、组件变体、原型、设计上下文、静态 HTML 转图层和 FigJam 流程图。动画、着色器和视频工具需要 Figma 宿主支持。升级后请重新运行 Bridge 并刷新 AI 客户端工具列表。

非浏览器客户端可把图片放在用户主目录的 `.figcn/imports/` 下。例如放入 `.figcn/imports/flags/cn.png`，调用 `figma_replace_images` 时传 `folder="flags"`，按文件主名匹配唯一同名图层。使用 `parentId` 限定搜索范围。先在副本上检查结果。

| 系统 | 最新版 | 运行环境 |
| --- | --- | --- |
| macOS | [下载 Apple Silicon 版](https://github.com/kailous/FigCN/releases/latest/download/FigCN-mac-arm64.zip) | macOS 13 及以上，菜单栏应用 |
| macOS | [下载 Intel 版](https://figcn.rainforest.org.cn/#intelDownloadBtn) | macOS 13 及以上，尚未经过实机测试，遇到问题请[反馈](https://figcn.rainforest.org.cn/community.html?cat=bug) |
| Windows | [下载 x64 版](https://github.com/kailous/FigCN/releases/latest/download/FigCN-win-x64.zip) | Windows 10 / 11，需 .NET 8 桌面运行时 |

Windows 版尚未完成实机测试。请解压整个压缩包，保留主程序旁的 `figcn-core.exe` 和 `plugin-bridge` 文件夹。

![开启 FigCN 后的 Figma 中文设计界面](docs/preview.png)

## 开启中文界面

1. **安装并打开 FigCN。** 在 Mac 上将 `FigCN.app` 拖入「应用程序」。在 Windows 上运行解压后的 `FigCN.exe`。
2. **安装本地证书。** FigCN 通过本地代理替换 Figma 语言包，不改动官方安装包。确认信任下载来源后，在 FigCN 中点击「安装证书」，按系统提示完成授权。
3. **启动汉化，重新打开 Figma。** 保持「智能网络适配」开启。点击「开启汉化服务」后，完全退出 Figma 再打开。网页版刷新页面即可。

**启动自检** 会检查系统代理、证书、Figma 进程和桌面缓存。默认跟随系统已启用的本机代理，验证通过后自动串联。没有系统代理时沿用系统网络，纯 TUN / VPN 无需填写端口。切网、唤醒后自动复检，连接中断可点击「重新检查网络」。可在设置中改为「强制直连」或「手动指定」。开启服务后，FigCN 会检查 Figma 连接和中文语言包。只有在编辑页检测到中文控件，「汉化」才会亮绿灯。AI MCP 单独显示。

**代理工具中途改了设置？** 自动适配会先确认变化并验证新线路。一分钟内两次自动恢复后，面板会提醒「请保持 FigCN 为系统代理」。让其他工具保持运行，遇到接管提示请取消。第三次冲突或验证失败时保留当前网络，暂停接管。可点击「恢复汉化」重试，或「保持当前网络」停止本次提醒。更换线路会短暂重启内核，请刷新设计文件，按需重连 Bridge。

**界面仍是英文？** 网页版请刷新。桌面端先保存并同步工作，在主面板点「仍是英文？修复桌面端…」，先试「仅重启」，仍无效再选「清理并打开」。如果没有这个入口，请完全退出 Figma（macOS 按 `⌘ Q`，Windows 从托盘退出），在 FigCN 点击「清理 Figma 缓存」，再打开 Figma。首次启动受阻、证书信任或代理冲突请查看[安装与排查指南](https://figcn.rainforest.org.cn/help.html)。

## 在画布上试试

| 想做什么 | 怎么用 |
| --- | --- |
| 找中文字体 | 在字体选择器输入「思源」或拼音，收藏常用字体。 |
| 中文搜插件 | 在「工具」中搜「斜切」找 Skew，或搜「抠图」找去背景工具。 |
| 固定常用插件 | 点击「工具」面板中插件旁的图钉，或在侧边栏点「＋」。右键图标可排序或移除。 |
| 减少工具切换 | 开启上下文菜单，选中文字、图形或画框时显示相应工具。可从「更多」固定常用操作。 |
| 改善加载速度 | 开启智能加速，自动测速选择连接路径。配置上游代理后还可比较直连和代理延迟，无需修改系统 hosts。 |

## 词典同步与更新通知

从 4.1.7 起，语言包、字体词典、插件词典或增强规则内容有变化时，FigCN 会发送系统通知。短时间内的多项更新会合并提醒。升级后请重新加载一次 Figma 页面。如需接收提醒，请在系统设置中允许 FigCN 发送通知。

## 手动更新（4.1.6 起）

点击「更新语言包」，即可一起检查中文语言包、字体词典、插件词典和增强规则。各项结果单独记录在日志中。某一项更新失败时，其他项仍会继续更新。运行中的 FigCN 会自动重新读取缓存。已打开的 Figma 编辑页会自动刷新词典，重新加载页面即可应用新的界面译文。

## 中文字体清单与端口设置（4.1.5 起）

启用中文字体增强后，FigCN 4.1.7 起会在启动时检查字体清单，此后约每分钟检查一次。已打开的 Figma 页面会自动更新中文名、拼音搜索和悬停提示。可在[中文字体清单](https://figcn.rainforest.org.cn/figma-chinese-fonts.html)提交字体名称。升级后请重新加载一次 Figma 页面。要使用某款字体，需先确保 Figma 能访问该字体。

启动时遇到代理端口被占用，FigCN 会自动切换到可用端口并记住新端口。

## 中文搜插件与插件共建

从 4.1.4 起，打开「设置 → 效率增强 → 中文搜插件」，在 Figma 的「工具」面板输入中文名或关键词。已收录的插件会同时显示中文名和英文原名，悬停时可查看匹配的中文简介。插件内部界面保持原样。

**找不到常用插件？** 在[插件共建页](https://figcn.rainforest.org.cn/plugins.html)粘贴 Figma Community 插件详情页链接。审核发布后，FigCN 4.1.7 起会在启动时检查插件词典，此后约每分钟检查一次。下载失败时继续使用上次校验通过的缓存。新增词条无需升级客户端。

## 让 AI 助手连接 Figma（可选）

FigCN Bridge 把当前设计文件连接到本机的 MCP 服务。可以使用支持本地 MCP 的 AI 助手，例如 WorkBuddy、DeepSeek Harness 或 Cursor。

1. 在 FigCN 中开启 **MCP 服务**，复制 Bridge 插件的 `manifest.json` 路径。
2. 在 Figma **桌面端**选择「插件 → 开发 → 从清单导入插件」，选择该文件。首次导入后，在要操作的设计文件里运行 **FigCN Bridge**。
3. 在「设置 → AI MCP」复制 **AI 接入提示词**，发给能配置本地 MCP 的 AI 助手。也可以手动添加服务，粘贴 FigCN 显示的地址。桌面端与 Bridge 使用固定端口 18456，旧配置请同步更新 AI 客户端。地址是 `http://127.0.0.1:18456/mcp`。仅支持 SSE 的客户端可使用 `http://127.0.0.1:18456/sse`。
4. 看到「已连接」后，先开启**只读保护**，选中一张卡片，试试下面的提问。

> 列出选中卡片里所有文字的字号、字重和颜色，按标题、正文、辅助信息分组。不要修改画布。

需要改稿时再关闭只读保护。例如，选中一个按钮后，可以要求助手「把按钮文案改成『保存草稿』，保留现有样式」。

### 更新 Bridge 与提示词

**豆包本地工作模式**　启用 AI MCP 并开启汉化服务，在目标文件中运行 FigCN Bridge。到「设置 → AI MCP → 快速接入 AI 客户端」复制「豆包专用提示词」，粘贴到支持访问本机的豆包本地工作模式，无需安装正式连接器。让豆包调用 figma_get_status，核对返回的文件名和页面。

从旧版升级时，请先安装 FigCN 4.2.6，重开各文件的 Bridge 并刷新 AI 客户端工具列表。仅更新插件无法启用本地目录导入、批量保存和大消息分块传输。

- **Bridge 热更新**　在「设置 → AI MCP」点击「更新插件」获取签名能力包，然后重开 Bridge。正常使用无需另下 ZIP，Release 中的独立 Bridge 包仅供离线备用。
- **提示词更新**　成功验证并安装后，FigCN 在接下来 24 小时内跳过自动检查。检查失败后可重试，也可以手动检查。更新后重新复制即可使用，无需重启。离线时使用本地缓存或内置提示词。

### 处理大型设计稿

- 读取大纲时，先用 `depth=0` 列出直接子层，再按 `nextOffset` 续读。多个文件同时连接时，先选定目标，用 `bridgeId` 固定后续操作。
- 通过 `figma_export_image` 传入 `output=file`，可将 PNG、JPG、PDF 或 SVG 保存到用户主目录的 `.figcn/exports/`，单文件最大 16 MiB。携带 Origin 的客户端仅支持内联导出。
- **删除默认只预览**。关闭只读保护后，AI 客户端传入 `dryRun=false` 就会执行，Bridge 不再弹窗确认。删除父图层会连同子层删除，删除集合会移除全部成员并可能影响变量绑定。建议先在副本中验证。

**收起与断开**　开启常用插件侧边栏后，点击 Bridge 的 × 会收起面板并保持连接。要断开连接，右键侧边栏图标，选择「停止 FigCN Bridge」。其他插件点 × 仍会正常关闭。

**数据与费用**　只读保护会阻止写入，仍允许读取设计内容。外部助手可能将内容发往云端模型，请在连接前确认文件可与该服务共享。FigCN 不限制 MCP 调用次数，免费额度与费用以所用平台为准。

[查看 AI 连接指南](https://figcn.rainforest.org.cn/help.html#ai) · [查看 Bridge 源码](mcp/plugin-bridge/)

## 工作原理

- **本地代理**　Rust 内核 `figcn-core` 处理 Figma 请求，支持 HTTP/2 连接复用和 WebSocket 转发。macOS 使用 SwiftUI 菜单栏，Windows 使用 WPF 托盘应用。
- **语言包和增强规则**　启动时优先读取本地缓存，再后台检查远程更新。[语言包仓库](https://github.com/kailous/figma-zh-CN-localized/tree/main/lang)维护主界面译文、插件词典、字体别名和拼音。[增强规则](docs/enhance-rules.json)配置分发地址、通用搜索关键词和界面选择器。客户端通过官网稳定路径获取插件词典及校验清单。
- **网络设置**　支持 HTTP、HTTPS、SOCKS4 和 SOCKS5 上游代理。卸载前请先停止服务并恢复代理设置。

## 从源码构建

在仓库根目录执行以下命令。桌面应用位于 [macos/](macos/) 和 [windows/](windows/)，共用 [Rust 内核](core/) 与 [Bridge 插件](mcp/plugin-bridge/)。

### macOS

安装 Rust、Cargo 和 Swift 工具链后运行：

```bash
bash scripts/build-macos-app.sh
```

输出位于 `dist-swift/FigCN.app`，构建脚本会一并打包 Bridge。

### Windows

安装 Rust、Cargo 和 .NET 8 SDK 后，在 PowerShell 中运行：

```powershell
cargo build --release --manifest-path core/Cargo.toml
$out = "dist-win/FigCN-win-x64"
dotnet publish windows/FigCN.csproj -c Release -r win-x64 --self-contained false -p:PublishSingleFile=true -o $out
Copy-Item core/target/release/figcn-core.exe $out -Force
Copy-Item mcp/plugin-bridge $out -Recurse -Force
```

完整打包步骤见 [GitHub Actions 发布流程](.github/workflows/release.yml)。

## 反馈与贡献

遇到漏译或兼容性问题，欢迎在[社区](https://figcn.rainforest.org.cn/community.html)或 [GitHub Issues](https://github.com/kailous/FigCN/issues) 提交。请附上操作系统、FigCN 版本和复现步骤，截图或日志中请隐去敏感信息。

## 致谢

- 感谢 [@Zombie7921](https://github.com/Zombie7921/FigCN) 的重构探索，为新版常见代理工具端口识别与优雅退出处理提供了宝贵参考。
- 感谢 [Moonvy/Figma-Net-OK](https://github.com/Moonvy/Figma-Net-OK) 提供的 Figma 直连测速与优选节点思路启发。
