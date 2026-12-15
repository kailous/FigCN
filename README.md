# FigCN

**不用修改 Figma 客户端**，网页版与官方桌面客户端都能随官方更新自动保持最新中文界面（Rust 极简内核 + macOS SwiftUI / Windows WPF 双端原生）。

> 官网与下载：[https://figcn.rainforest.org.cn/](https://figcn.rainforest.org.cn/) · [使用帮助](docs/HELP.md) · [Releases](https://github.com/kailous/FigCN/releases)

## 特性亮点

- **零修改官方客户端，时刻保持最新**：不篡改客户端文件、不装浏览器插件，Figma 官方每次升级后无需等待汉化补丁或重装软件，网页与客户端同步自动生效。

- **极简原生架构**：彻底移除 Electron 与 `mitmproxy`，macOS 版（SwiftUI + `NSPopover`）打包体积约 **3.9 MB**，Windows 版采用原生 C# WPF + .NET 8 托盘应用。
- **选择性 TLS 拦截**：`figcn-core` 仅对 `www.figma.com` 解密并替换中文语言包，其余所有 HTTPS 流量直接 TCP 隧道透传，不影响其他网站与系统服务。
- **本地缓存优先 + 启动预热**：代理启动时后台异步校验并更新 `~/.figcn/cache/zh.json`（含 JSON 合法性校验），命中时毫秒级响应；无缓存且拉取失败时回退 `HTTP 307` 重定向。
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
