# FigCN 使用帮助

本文档介绍新版原生 **FigCN（Figma 汉化代理助手）** 的功能、使用方法与常见问题排查指南。

## 1. 项目简介

- **核心原理**：FigCN 通过本地代理替换 Figma 语言包，并按设置启用中文搜索、上下文菜单和插件侧边栏。无需修改 Figma 安装包。
- **双端原生外壳**：
  - **macOS**：SwiftUI + 原生 `NSPopover` 菜单栏应用（macOS 13+）。
  - **Windows**：C# WPF + .NET 8 系统托盘应用（Windows 10/11）。

## 2. 系统要求

| 平台 | 最低要求 |
| --- | --- |
| macOS | macOS 13.0 (Ventura) 及以上（Apple Silicon 或 Intel） |
| Windows | Windows 10 / 11 x64（需安装 .NET 8 Desktop Runtime） |

## 3. 安装与首次使用

### macOS

1. M 系列芯片请选择 Apple Silicon 版，Intel 处理器请选择 [Intel 版](https://figcn.rainforest.org.cn/#intelDownloadBtn)。从 4.2.5 升级的 Intel 用户请手动下载对应安装包。Intel 版尚未经过实机测试，遇到问题请[反馈](https://figcn.rainforest.org.cn/community.html?cat=bug)。从 Release 下载或通过 `bash scripts/build-macos-app.sh` 构建得到 `FigCN.app`，拖入 `/Applications`。
2. 首次打开若提示无法验证开发者，可在系统设置「隐私与安全性」中允许运行，或在终端执行：
   ```bash
   xattr -dr com.apple.quarantine /Applications/FigCN.app
   ```
3. 点击菜单栏图标打开控制面板：
   - 若顶部提示根证书未受信任，先点击 **安装证书**（会写入系统钥匙串并设为始终信任）。
   - 保持 **智能网络适配** 开启，使用纯 TUN 或 VPN 时无需填端口。
   - 点击 **开启汉化服务**：**首次启动会弹出一次管理员密码授权**，用于安装白名单系统代理辅助工具（`/Library/Application Support/FigCN/figcn-proxy-helper`），之后启停代理和恢复网络均不再弹窗。

![macOS 首次打开已损坏提示](./images/guide/macos-damaged-dialog.webp)
![FigCN 控制面板就绪状态](./images/guide/figcn-panel-ready.webp)

### Windows

1. 下载并解压 Windows x64 压缩包（需要 .NET 8 桌面运行时），运行 `FigCN.exe`。
2. 首次使用点击 **安装证书**，程序会通过系统 `X509Store` 将 `figcn-ca.cer` 导入当前用户的「受信任的根证书颁发机构」（通常无需 UAC 提权）。
3. 保持 **智能网络适配** 开启，点击 **开启汉化服务**。

![Windows 10/11 排查流程](./images/guide/win-troubleshoot.webp)

## 4. 控制面板功能说明

### 4.1 代理控制与状态机

- **开启汉化服务**：启动 `figcn-core` 并等待端口就绪（`[FigCN] READY`）后，自动备份当前系统代理并切换至本地监听地址（默认 `127.0.0.1:8080`）。
- **停止汉化服务**：停止代理内核，恢复接管前的代理设置。若其他工具已接管，则保留当前网络。
- **异常退出恢复**：若软件意外崩溃或被强杀，下次打开检测到遗留备份时，顶部会弹出黄色/橙色横幅，点击 **立即恢复** 即可一键还原网络。

### 4.2 智能网络适配与代理冲突

- **启动自检** 会检查网络、证书、Figma 进程和缓存。开启服务后打开设计文件，检测到中文控件时「汉化」才会亮绿灯。无需启用 AI MCP。
- **自动适配** 默认跟随系统已启用的本机 HTTP 或 SOCKS5 代理，验证连接后自动串联。纯 TUN 或 VPN 沿用系统网络，切网或唤醒后复检。连不上时可点「重新检查网络」。
- **代理冲突** 一分钟内两次自动恢复后请保持 FigCN 为系统代理，取消其他工具的接管请求。第三次冲突或验证失败时暂停接管，可选「恢复汉化」或「保持当前网络」。
- **手动指定** 旧版手动配置会保留。使用 PAC、远程代理或不同 HTTP 与 HTTPS 地址时，请先确认网络要求，停服后到「设置 → 通用与代理」指定地址。手动和强制直连模式不会自动接管。

### 4.3 语言包缓存策略（本地优先）

- **启动后台预热**：代理启动后，内核会在后台异步检查并更新 `~/.figcn/cache/zh.json`（不阻塞端口启动），写入前会进行 JSON 合法性校验。
- **本地优先 + 307 兜底**：命中 Figma 语言包请求时优先直接返回本地缓存的 `zh.json` 并静默触发后台更新；若本地尚无缓存且远程拉取失败，则自动返回 `HTTP 307` 重定向至在线地址。
- 点击 **更新语言包** 可同时检查中文语言包、字体词典、插件词典和增强规则。各项结果可在日志中查看。已打开的 Figma 编辑页会自动读取新词典，界面译文需重新加载页面后生效。4.1.7 起，语言包、字体词典、插件词典或增强规则内容有变化时，FigCN 会发送系统通知。短时间内的多项更新会合并提醒。

### 4.4 证书与 Figma 缓存清理

- **安装 / 重装证书**：自动调用 `figcn-core init-ca` 生成 `~/.figcn/ca/figcn-ca.cer` 并导入系统信任库。
- **清理 Figma 缓存**：请先保存并同步工作。清理范围包括 Figma 桌面端及其个人配置目录中的 `Cache`、`Code Cache` 和 Service Worker 缓存。正常使用也会生成缓存，建议先尝试仅重启。

### 4.5 中文搜索与上下文菜单

在字体选择器里输入「思源」或 pingfang，用方向键选中候选项，回车确认。点星号收藏常用字体。搜索只帮助定位字体，不会安装缺失的字体。

在插件搜索框输入「抠图」或「样机」，FigCN 会匹配对应的英文关键词。选中文字时，上下文菜单显示文字操作；多选图层时，可直接对齐。

![中文字体增强与星标收藏](./images/guide/chinese-fonts-picker.webp)
![插件双语名称与悬停中文简介](./images/guide/chinese-plugin-search.webp)
![上下文菜单按图层类型智能切换与自定义固定](./images/guide/context-toolbar-overview.webp)

### 4.6 常用插件侧边栏

打开 Figma 的「工具」面板，点击插件旁的图钉。也可以点侧边栏的「＋」搜索并固定插件。右键图标可调整顺序或移除。

如果没有看到侧边栏，请检查 FigCN 的「常用插件侧边栏」开关，再打开设计文件。

![右侧常用插件侧边栏](./images/guide/plugin-sidebar-pin.webp)
![FigCN Bridge 后台保活与只读保护](./images/guide/bridge-keep-alive.webp)

### 4.7 连接 AI 助手

在 FigCN 开启 MCP 服务，复制 Bridge 插件的 manifest.json 路径。在 Figma 桌面端的「插件 → 开发」中选择从清单导入插件，首次导入后在目标文件里运行 FigCN Bridge。

在「设置 → AI MCP」复制 AI 接入提示词并发给 AI 助手。也可以手动添加服务，粘贴 FigCN 显示的地址。默认使用 http://127.0.0.1:18456/mcp；仅支持 SSE 的客户端可使用 http://127.0.0.1:18456/sse。

看到「已连接」后，先开启只读保护，选中一张卡片，试着问「这张卡片用了哪些颜色？」需要改稿时再关闭只读保护。

MCP 端口固定为 18456，曾自定义端口的用户请同步调整 AI 客户端。

**豆包专用提示词**　启用 AI MCP 并开启汉化服务，在目标文件中运行 FigCN Bridge。到「设置 → AI MCP → 快速接入 AI 客户端」复制「豆包专用提示词」，粘贴到支持访问本机的豆包本地工作模式，无需安装正式连接器。让豆包调用 figma_get_status，核对返回的文件名和页面。

FigCN 4.2.6 内置 Bridge 1.1.1，提供 [67 个 MCP 工具与示例](https://figcn.rainforest.org.cn/mcp.html)。支持批量操作、图片和 SVG 导入、富文本、自动布局、组件变体、原型、设计上下文、静态 HTML 转图层和 FigJam 流程图。动画、着色器和视频工具需要 Figma 宿主支持。升级后请重新运行 Bridge 并刷新 AI 客户端工具列表。

非浏览器客户端可把图片放在用户主目录的 `.figcn/imports/` 下。例如放入 `.figcn/imports/flags/cn.png`，调用 `figma_replace_images` 时传 `folder="flags"`，按文件主名匹配唯一同名图层。使用 `parentId` 限定搜索范围。先在副本上检查结果。

多文件同时打开时，先确认目标文件。读取大型页面可按 nextOffset 继续翻页。导出 PNG 或 SVG 时可指定 output=file，保存到用户主目录的 .figcn/exports/，每个文件最大 16 MiB。带 Origin 的请求只支持内联导出和删除预览。

删除默认仅预览。关闭只读保护后，传入 dryRun=false 会直接执行，Bridge 不再弹窗。删除父层会连同子层删除，删除变量集合会移除全部成员。请先在副本中测试。

收起后 Bridge 会在后台保持连接。要结束连接，请右键它的图标，选择「停止 FigCN Bridge」。其他插件点 × 仍会正常关闭。

支持连接本地 MCP 服务的 Agent 都可接入，例如 WorkBuddy、DeepSeek Harness 和 Cursor。FigCN 不限制 MCP 调用次数，外部工具与模型的额度和费用由服务商决定。

![导入 FigCN Bridge 清单](./images/guide/mcp-import-bridge.webp)
![AI 客户端中的 MCP 工具列表（旧版截图）](./images/guide/mcp-client-tools.webp)
![AI 读取 Figma 画布结构](./images/guide/mcp-read-canvas.webp)

## 5. 常见问题 FAQ

**Q1：启动代理后 Figma 还是英文？**
先检查 FigCN 面板上的证书和网络提示，打开设计文件。网页版请刷新。桌面端先保存并同步工作，点「仍是英文？修复桌面端…」，先选「仅重启」，仍是英文再选「清理并打开」。

**Q2：打开 Figma 提示「您的连接不是私密连接」？**
请确认已经在 FigCN 面板中点击过 **安装证书**（且顶部红色未信任横幅已消失），然后彻底重启 Figma 客户端。

**Q3：退出 FigCN 后上不了网怎么办？**
重新打开 FigCN，点击 **恢复系统代理**（或顶部遗留恢复横幅中的 **立即恢复**）。

## 6. 隐私与安全说明

汉化在本机完成。连接外部 Agent 后，它可以通过 Bridge 读取设计内容，所用模型可能在云端处理这些内容。只读保护可阻止修改画布，但不会阻止读取。

![单域名隔离与开源可审计安全声明](./images/guide/mg-security-audit.webp)
