# FigCN — 开源 Figma 中文汉化与智能加速助手（macOS / Windows）

**FigCN** 是一款**永久免费开源**的 **Figma 官方桌面客户端中文汉化与智能加速工具**，支持 **macOS 13+** 与 **Windows 10/11**。区别于仅支持网页版的浏览器插件（如 FigmaCN / FigmaEX），FigCN 通过轻量级本地选择性代理（Rust 内核 `figcn-core`）实时替换语言包，**零修改 Figma 官方安装包**，让 100% 官方原版桌面端与网页版随官方版本自动保持最新中文界面，并依托自动化汉化工作流快速同步最新词条。

> ⭐ 如果 FigCN 帮到了你，欢迎点一下右上角 **Star** 支持开源维护！

### 立即免费下载（最新版）

| 平台 | 直接下载 | 说明 |
| :--- | :--- | :--- |
| **macOS（Apple Silicon / macOS 13+）** | **[直接下载 FigCN-mac-arm64.zip](https://github.com/kailous/FigCN/releases/latest/download/FigCN-mac-arm64.zip)** | 原生 SwiftUI 菜单栏应用，约 4.9 MB，支持客户端自动更新 |
| **Windows（Windows 10 / 11 测试版）** | **[直接下载 FigCN-win-x64.zip](https://github.com/kailous/FigCN/releases/latest/download/FigCN-win-x64.zip)** | 原生 C# WPF 托盘应用（早期测试版，欢迎在社区或 Issues 反馈） |

> 🌐 [官网主页](https://figcn.rainforest.org.cn/) · 📦 [全部历史版本 (Releases)](https://github.com/kailous/FigCN/releases/latest) · 💬 [社区论坛与漏译反馈](https://figcn.rainforest.org.cn/community.html) · ⚖️ [汉化方案对比](https://figcn.rainforest.org.cn/compare.html) · 📖 [使用帮助与排查](https://figcn.rainforest.org.cn/help.html)

![FigCN 汉化后的 Figma 官方桌面客户端全中文界面](docs/preview.png)

## 3 步快速上手（一分钟开启中文界面）

1. **下载安装**：点击上方对应系统链接直接下载安装包（先确保已安装 Figma 官方最新版桌面端）。
   - *macOS 首次打开若提示「已损坏」或「无法验证开发者」*：因个人免费开源项目未购苹果商业签名，将 `FigCN.app` 拖入「应用程序」后，在终端执行 `xattr -cr /Applications/FigCN.app` 即可正常打开。
2. **安装证书并启动**：打开 FigCN 点击 **「安装证书」** 完成首次本地信任授权；若同时使用其他代理工具，勾选 **「使用上游代理」** 并点击 **「侦测」**，随后点击启动。
3. **清理缓存并重启 Figma**：完全退出 Figma（macOS 按 `Cmd + Q`，Windows 从右下角托盘彻底退出），在 FigCN 点击 **「清理 Figma 缓存」**，重新打开 Figma 即可看到完整中文界面。

## 常见 Figma 汉化方案客观对比

| 维度 | FigCN（本地选择性代理） | 浏览器扩展（如 FigmaEX / FigmaCN） | 第三方重打包桌面客户端 |
| :--- | :--- | :--- | :--- |
| **支持端** | 官方桌面客户端 + 网页版 | 仅浏览器网页版 | 仅桌面客户端 |
| **是否修改官方安装包** | 否（100% 官方原版） | 否（运行在浏览器内） | 是（基于旧版客户端修改打包） |
| **跟进官方桌面端更新** | 自动同步，支持官方全部性能与功能更新 | 随网页版自动更新 | 无法直接跟进，偶发「版本太低」强制更新提示 |
| **语言包更新速度** | 自动化汉化工作流，免重装云端热更新 | 随扩展商店更新 | 需等待作者重新打包并手动重装 |
| **安装包体积** | macOS 约 4.9 MB（原生 SwiftUI）/ Windows 原生 WPF | 浏览器插件 | 完整客户端体积（数百 MB） |
| **附加功能** | 双向 HTTP/2 极速连接池、免改 hosts 双路智能加速、中文字体气泡与搜索收藏、中文搜插件、上下文菜单、自动更新 | FigmaEX 等提供非常丰富的网页端增强功能 | 以汉化为主 |
| **适用场景** | 主要使用 **Figma 官方桌面端** 的设计师 | 习惯在 Chrome / Edge **网页端** 使用 Figma | 临时应急使用 |

## 特性亮点

- **零修改官方客户端，时刻保持最新**：不篡改客户端文件、不装浏览器插件，Figma 官方每次升级后无需等待汉化补丁或重装软件，网页与客户端同步自动生效。

- **极简原生架构**：彻底移除 Electron 与 `mitmproxy`，macOS 版（SwiftUI + `NSPopover`）打包体积约 **4.9 MB**，Windows 版采用原生 C# WPF + .NET 8 托盘应用。
- **双向 HTTP/2 多路复用 + WebSocket 透明转发（v3.0.2）**：本地 MITM 与上游 `www.figma.com` 均启用 HTTP/2 长连接复用池，消除逐请求重复 TCP/TLS 握手开销，开启汉化后的启动与画布加载速度与官方原版一致；同时完整支持 Figma 126+ 编辑器实时协作 WebSocket（`101 Switching Protocols`）双向透传。
- **选择性 TLS 拦截**：`figcn-core` 仅对 `www.figma.com` 解密并替换中文语言包，其余所有 HTTPS 流量直接 TCP 隧道透传，不影响其他网站与系统服务。
- **Figma 智能加速（双路自动择优）**：通过多源 DoH（含亚太 ECS 探测）发现 Figma 边缘节点并发 TLS/HTTPS 测速，代理层直接连接最优 IP，**无需修改系统 `hosts`**；同时启用上游代理时自动对比「优选直连 vs 上游代理」延迟，按域名自动选更快路径，支持免重启热生效与直连失败自动回退上游代理。
- **模块化效率增强（规则远程热更新）**：内置 **中文搜插件**（纯代理层改写，零 JS 注入）、**中文字体选择器**（悬浮中文气泡 + 中文/拼音搜索 + 常用字体收藏，网页与桌面端互通）与 **上下文菜单**（按选中图层类型动态切换，支持「更多」菜单自定义固定到主栏），三大功能均支持独立开关；DOM 选择器、字体映射与词典外置于 [docs/enhance-rules.json](docs/enhance-rules.json)，支持云端热更新免发版适配。
- **内存零拷贝缓存 + 启动预热**：代理启动时后台异步校验并更新 `~/.figcn/cache/zh.json` 并加载至内存，命中时 `<10ms` 零拷贝响应；无缓存且拉取失败时回退 `HTTP 307` 重定向。
- **客户端自动更新 & 一键复制日志（v3.0.2）**：自动检测新版本并支持一键下载校验、原子替换与自动重启升级；日志面板支持一键复制（自动附带版本号与系统环境），方便排查反馈。
- **上游代理与防回环保护**：支持 `http://`、`https://`、`socks5://`、`socks4://` 上游代理及常见端口探测，自动过滤自身监听端口并检测外部代理工具抢占。
- **macOS 首次授权后免密**：内置白名单 `figcn-proxy-helper`，首次启动授权后，后续启停代理与恢复网络均无需再次输入密码。

## 仓库结构

```text
FigCN/
├── core/        # 跨平台 Rust 轻量代理内核 (figcn-core)
├── macos/       # macOS 原生 SwiftUI 菜单栏应用 + ProxyHelper
├── windows/     # Windows 原生 C# WPF (.NET 8) 托盘应用
├── icon/        # 应用与菜单栏模板图标
├── scripts/     # macOS 一键编译打包脚本 (build-macos-app.sh)
└── docs/        # 使用帮助与排查指南 (HELP.md)
```

## 构建指南

### macOS 原生版

前置依赖：Rust（`cargo`）与 Swift 工具链（macOS 13+）。

```bash
bash scripts/build-macos-app.sh
```

输出产物位于 `dist-swift/FigCN.app`。

### Windows 原生版

前置依赖：Rust（`cargo`）与 .NET 8 SDK（Windows 10/11）。

```bash
cd core && cargo build --release && cd ..
dotnet publish windows/FigCN.csproj -c Release -r win-x64 --self-contained false -p:PublishSingleFile=true -o dist-win/FigCN-win-x64
```

也可以直接在 GitHub 仓库的 **Actions -> Build Windows Beta (Native) -> Run workflow** 云端构建 Windows 测试版产物。

更多使用说明与常见问题排查请查看 [使用帮助](docs/HELP.md)。

## 致谢

- 感谢 [@Zombie7921](https://github.com/Zombie7921/FigCN) 的重构探索，为新版常见代理工具端口识别与优雅退出处理提供了宝贵参考。
- 感谢 [Moonvy/Figma-Net-OK](https://github.com/Moonvy/Figma-Net-OK) 提供的 Figma 直连测速与优选节点思路启发。
