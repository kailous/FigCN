---
name: figcn-iteration
description: 在 FigCN 仓库规划、实现或审查功能迭代、修复、双端 UI、MCP 与 Bridge 更新、词典更新及版本发布时使用。按影响范围选择验证步骤。单纯咨询或润色文案可跳过。
---

# FigCN 迭代流程

先读根目录 AGENTS.md，按用户要求决定做到规划、实现、审查或发布哪一步。规划和审查保持只读。以下路径与命令均相对仓库根目录。

## 确定改动边界

- 查看 `git status --short` 和相关 diff，保留已有工作。搜索相关 dev-notes 和当前实现，核对历史遗留项。生成文档或签名包之前先确认会覆盖哪些文件。
- 用一个可观察的例子描述目标。修复先复现，记录触发条件、当前结果和期望结果。复杂功能按用户可独立验证的行为拆分，每一项写出成功、失败和恢复的验收条件。
- 从两端入口追到实际执行层，再追踪结果如何回到界面。列出受影响的配置、共享协议、资源和文档。若涉及持久化或独立更新，说明旧配置、旧客户端、新旧资源混用时的行为和回退办法。
- 每次完成一项端到端行为，先跑对应回归再继续。修复尽量补一个改前失败、改后通过的测试。小改动直接在回复中交代证据即可。

## 按影响范围选取检查

跨模块时合并相关项。脚本变化时以当前源码和 .github/workflows 为准。

### 桌面入口与服务

对照 macos/Sources/FigCN 下的 MenuBarView.swift、SettingsView.swift、AppState.swift 与 windows/MainWindow.xaml、MainWindow*.cs。检查默认值、保存后重启、操作中重复点击、失败提示和重试。界面改动分别查看两端渲染，覆盖长中文和禁用态。

服务变更继续检查两端 CoreProcessManager、SystemProxyManager、证书管理及 core/src。代理相关改动覆盖启动失败、异常退出和原设置恢复，在隔离环境验证。用 `dotnet run --project scripts/tests/windows-recovery/Recovery.csproj` 检查 Windows 恢复逻辑。

共享内核运行 `cargo test --locked --manifest-path core/Cargo.toml`。按需在对应环境运行 `swift build --package-path macos`、`dotnet build windows/FigCN.csproj`。交付包另按发布工作流构建。

### MCP 与 Bridge

- 先分清 mcp/plugin-bridge 下的画布实现、core/src/file-tools.json 与 mcp.rs 的本地能力、根目录 plugin-bridge 的分发入口。沿实际加载路径确认本次需要更新哪些层。
- 对齐 tools.json、code.js 分派、ui.html、权限与返回值。检查工具列表、只读拒绝、连接中断和重连。批量写入检查预检和部分失败提示。用测试文件验证真实画布。
- 先跑 `node scripts/test-mcp-authoring.mjs --source` 和 `node scripts/test-mcp-design.mjs` 验证源码。再跑 `node scripts/test-mcp-authoring.mjs` 和 `node scripts/test-bridge-versions.mjs` 验证 docs/mcp-pack.json。对比根目录分发文件，检查缺失文字、重复 ID、多结果引用、部分成功、断线和结果回传失败。
- 安装更新另跑 `bash scripts/test-bridge-sync.sh`，核对 Swift 和 .NET 两段结果。Rust 的 pack 和 prompt 单测覆盖主安装入口，另在临时主目录验证首次安装图标、旧包升级、主动回退后重启、显式更新，以及失败检查能再次发起。核对 docs/prompts/ai-setup.md、内置 AISetup.md 和签名提示词中的 figcn-guide。
- 准备签名更新时检查 scripts/sign-mcp-pack.py 对 docs/mcp-pack.json、mcp-version.json 和 mcp.html 的写入及差异。沿用现有签名流程，保护私钥。注明哪些能力需要升级内核、重启 Bridge 或刷新客户端列表。

### 汉化、资源与官网

沿 core/src/injection.js、enhance.js、docs/enhance-rules.json 和 docs/lib 追踪实际来源。首次用 `npm ci --prefix docs` 和 `npm ci --prefix scripts/tests` 安装依赖，然后运行 `npm test --prefix scripts/tests`。使用本地 PGlite 和 DOM 模拟社区乱序、翻页重试、回复事务、下载恢复和词典更新，不提交生产数据。覆盖首次加载、更新失败保留上一版、恢复后刷新和关闭功能。检查真实 Figma 页面是否影响用户内容。

用户操作改变时核对 README、帮助页和对应指南。生成指南优先修改 scripts/build-guides.mjs，再运行 `node scripts/build-guides.mjs`，检查生成页、索引和 llms 文件差异。

## 发布与交接

仅在发布相关任务中执行发布检查。按 .github/workflows/release.yml 核对标签、两端版本和架构、内核、包内 Bridge、备用包、docs/version.json、官网下载、更新日志及 dev-notes 发布说明。分别验证全新安装和旧版升级。仅在用户要求发布时推送或上线，发布后复查实际下载和版本。

结束前检查相关 diff 与 `git diff --check`。按平台列出编译、自动化、渲染、实机结果，区分通过、失败、未执行和不适用。写明测试对象和环境限制。实现时将未完成的双端差异记入 dev-notes，包含复现步骤、影响、临时恢复办法和下次验证条件。只读审查只在交付报告中记录这些差异，不改仓库。
