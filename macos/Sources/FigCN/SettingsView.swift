import ProxyPolicy
import AppKit
import SwiftUI

enum SettingsTab: String, CaseIterable, Identifiable {
    case general = "通用与代理"
    case enhance = "效率增强"
    case mcp = "AI MCP"
    case logs = "运行日志"
    case about = "关于 FigCN"

    var id: String { rawValue }

    var icon: String {
        switch self {
        case .general: return "slider.horizontal.3"
        case .enhance: return "sparkles"
        case .mcp: return "cpu"
        case .logs: return "terminal"
        case .about: return "info.circle"
        }
    }

    var subtitle: String {
        switch self {
        case .general: return "管理开机自启动、智能加速、上游代理与本地根证书"
        case .enhance: return "按需开启 Figma 画布增强模块，规则支持云端热更新"
        case .mcp: return "本地原生双协议 Figma MCP，全兼容国内外 AI Agent"
        case .logs: return "实时查看内核运行与代理命中记录，支持一键复制排查"
        case .about: return "版本信息、自动更新与社区支持渠道"
        }
    }
}

struct SettingsView: View {
    @ObservedObject var state: AppState
    @State private var selectedMcpPreset: McpClientPreset = .aiPrompt
    @State private var doubaoNote = ""
    @State private var copiedConfigRecently: Bool = false
    @State private var portText: String = ""

    var body: some View {
        HStack(spacing: 0) {
            sidebar
            Divider()
            detailPane
        }
        .frame(width: 760, height: 590)
        .ignoresSafeArea(.container, edges: .top)
        .onAppear {
            portText = String(state.config.port)
        }
    }

    // MARK: - 左侧导航栏（SaaS / macOS 原生风格）

    private var sidebar: some View {
        VStack(alignment: .leading, spacing: 0) {
            // 为隐藏式红黄绿标题栏留出呼吸感
            HStack(spacing: 8) {
                Text("FigCN")
                    .font(.system(size: 15, weight: .bold))
                Text("v\(state.appVersion)")
                    .font(.system(size: 10.5, weight: .medium, design: .monospaced))
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(
                        RoundedRectangle(cornerRadius: 5, style: .continuous)
                            .fill(Color.primary.opacity(0.07))
                    )
                Spacer()
            }
            .padding(.top, 38)
            .padding(.horizontal, 16)
            .padding(.bottom, 16)

            VStack(spacing: 3) {
                ForEach(SettingsTab.allCases) { tab in
                    SidebarNavRow(
                        tab: tab,
                        isSelected: state.settingsTab == tab,
                        badgeDot: tab == .mcp && state.mcpBridgeConnected ? .green : nil
                    ) {
                        state.settingsTab = tab
                    }
                }
            }
            .padding(.horizontal, 10)

            Spacer()

            // 底部服务状态胶囊
            HStack(spacing: 7) {
                Circle()
                    .fill(state.phase == .running ? Color.green : Color.secondary.opacity(0.45))
                    .frame(width: 7, height: 7)
                VStack(alignment: .leading, spacing: 1) {
                    Text(state.phase == .running ? "代理运行中" : "代理未启动")
                        .font(.system(size: 11.5, weight: .medium))
                    Text(state.phase == .running ? "127.0.0.1:\(state.config.port)" : "在菜单栏一键开启")
                        .font(.system(size: 10, design: .monospaced))
                        .foregroundStyle(.secondary)
                }
                Spacer()
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 9)
            .background(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .fill(Color.primary.opacity(0.045))
            )
            .overlay(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .strokeBorder(Color.primary.opacity(0.07), lineWidth: 1)
            )
            .padding(12)
        }
        .frame(width: 196)
        .background(Color.primary.opacity(0.025))
    }

    // MARK: - 右侧内容区

    private var detailPane: some View {
        VStack(spacing: 0) {
            // 顶部页面标题头
            HStack(alignment: .center) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(state.settingsTab.rawValue)
                        .font(.system(size: 18, weight: .semibold))
                    Text(state.settingsTab.subtitle)
                        .font(.system(size: 12))
                        .foregroundStyle(.secondary)
                }
                Spacer()
            }
            .padding(.top, 26)
            .padding(.horizontal, 24)
            .padding(.bottom, 16)

            Divider()
                .opacity(0.6)

            ScrollView(.vertical, showsIndicators: true) {
                VStack(alignment: .leading, spacing: 14) {
                    switch state.settingsTab {
                    case .general:
                        generalTab
                    case .enhance:
                        enhanceTab
                    case .mcp:
                        mcpTab
                    case .logs:
                        logsTab
                    case .about:
                        aboutTab
                    }
                }
                .padding(.horizontal, 24)
                .padding(.vertical, 16)
            }
            .id(state.settingsTab)
            .clipped()

            if let fb = state.actionFeedback {
                Divider()
                HStack(spacing: 7) {
                    Image(systemName: fb.tone == .error ? "xmark.circle.fill" : (fb.tone == .success ? "checkmark.circle.fill" : "info.circle.fill"))
                        .foregroundStyle(fb.tone == .error ? .red : (fb.tone == .success ? .green : .blue))
                    Text(fb.message)
                        .font(.system(size: 12))
                    Spacer()
                }
                .padding(.horizontal, 20)
                .padding(.vertical, 9)
                .background(.ultraThinMaterial)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    // MARK: - Tab 1: 通用与代理

    private var generalTab: some View {
        VStack(alignment: .leading, spacing: 14) {
            settingsSection(title: "启动与网络") {
                settingToggleRow(
                    title: "开机自启动",
                    desc: "登录系统后静默启动 FigCN 并自动开启汉化代理",
                    isOn: Binding(
                        get: { state.config.launchAtLogin },
                        set: { state.toggleLaunchAtLogin($0) }
                    ),
                    disabled: false
                )

                Divider().opacity(0.5)

                settingToggleRow(
                    title: "Figma 智能加速",
                    desc: "免改 hosts，自动对比直连与上游代理并择优最快节点",
                    isOn: $state.config.fastDirectEnabled,
                    disabled: state.phase == .running || state.phase.isBusy
                ) {
                    state.saveConfig()
                }

                Divider().opacity(0.5)

                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("本地监听端口")
                            .font(.system(size: 13, weight: .medium))
                        Text("仅在当前设备本机环回监听，不对外网暴露")
                            .font(.system(size: 11))
                            .foregroundStyle(.secondary)
                    }
                    Spacer()
                    Text("127.0.0.1:")
                        .font(.system(size: 12, design: .monospaced))
                        .foregroundStyle(.secondary)
                    TextField("8080", text: $portText)
                        .textFieldStyle(.roundedBorder)
                        .frame(width: 82)
                        .disabled(state.phase == .running || state.phase.isBusy || state.isDetectingUpstream)
                        .onChange(of: state.config.port) { value in
                            if state.phase.isBusy || state.phase == .running { portText = String(value) }
                        }
                        .onChange(of: portText) { val in
                            if let p = Int(val.trimmingCharacters(in: .whitespaces)), (1024...65535).contains(p) {
                                state.config.port = p
                                state.saveConfig()
                            }
                        }
                }
            }

            settingsSection(title: "智能网络适配") {
                Picker("连接方式", selection: Binding(
                    get: { state.config.proxyMode },
                    set: { state.selectProxyMode($0) }
                )) {
                    Text("自动适配").tag(ProxyMode.automatic)
                    Text("强制直连").tag(ProxyMode.direct)
                    Text("手动指定").tag(ProxyMode.manual)
                }
                .pickerStyle(.segmented)
                .disabled(state.phase == .running || state.phase.isBusy || state.isDetectingUpstream)
                if state.config.proxyMode == .manual {
                    HStack(spacing: 8) {
                        TextField("http://127.0.0.1:7890", text: Binding(get: { state.config.upstream }, set: { state.editUpstream($0) }))
                            .textFieldStyle(.roundedBorder)
                            .disabled(state.phase == .running || state.phase.isBusy || state.isDetectingUpstream)

                        PillActionButton(
                            title: state.isDetectingUpstream ? "探测中…" : "重新侦测",
                            icon: "magnifyingglass",
                            disabled: state.isDetectingUpstream || state.phase == .running || state.phase.isBusy
                        ) {
                            state.detectUpstream(replace: true)
                        }
                    }
                }
                Text(state.networkDetails).font(.caption).foregroundStyle(.secondary)
                Text(state.config.proxyMode == .automatic
                    ? "自动使用当前网络或本机代理，TUN / VPN 无需额外配置。切网和唤醒后自动检查连接。"
                    : "固定连接方式，不自动接管。停止汉化服务后可切换模式。")
                    .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }

            settingsSection(title: "证书与网络维护") {
                HStack {
                    HStack(spacing: 8) {
                        Image(systemName: state.caInstalled ? "checkmark.shield.fill" : "exclamationmark.shield.fill")
                            .foregroundStyle(state.caInstalled ? .green : .orange)
                            .font(.system(size: 16))
                        VStack(alignment: .leading, spacing: 2) {
                            Text(state.caInstalled ? "本地根证书已信任" : "尚未信任本地根证书")
                                .font(.system(size: 13, weight: .medium))
                            Text("仅用于本地解析 Figma 语言包，私钥仅保存于本机")
                                .font(.system(size: 11))
                                .foregroundStyle(.secondary)
                        }
                    }
                    Spacer()
                    PillActionButton(
                        title: state.isInstallingCA ? "安装中…" : (state.caInstalled ? "重新安装" : "一键安装"),
                        style: state.caInstalled ? .secondary : .primary,
                        disabled: state.isInstallingCA
                    ) {
                        state.installCA()
                    }
                }

                Divider().opacity(0.5)

                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("恢复系统代理")
                            .font(.system(size: 13, weight: .medium))
                        Text("若异常退出导致系统代理残留，可一键恢复到备份状态")
                            .font(.system(size: 11))
                            .foregroundStyle(.secondary)
                    }
                    Spacer()
                    PillActionButton(
                        title: state.isRestoringProxy ? "恢复中…" : "立即恢复",
                        disabled: state.isRestoringProxy || state.phase == .running || state.phase.isBusy || state.isDetectingUpstream
                    ) {
                        state.restoreSystemProxyManually()
                    }
                }
            }
        }
    }

    // MARK: - Tab 2: 效率增强

    private var enhanceTab: some View {
        VStack(alignment: .leading, spacing: 14) {
            if state.phase == .running {
                inlineNotice("当前服务运行中，修改增强开关需先在菜单栏停止服务再重新开启。")
            }

            settingsSection(title: "画布与搜索增强模块") {
                settingToggleRow(
                    title: "中文搜插件",
                    desc: "用中文搜索插件，查看已收录插件的中文名和卡片简介。",
                    isOn: $state.config.enhancePluginSearch,
                    disabled: state.phase == .running || state.phase.isBusy
                ) { state.saveConfig() }

                Divider().opacity(0.5)

                settingToggleRow(
                    title: "中文字体增强",
                    desc: "悬停显示 165+ 常用字体中文名气泡，支持中文 / 拼音首字母搜索候选与常用收藏",
                    isOn: $state.config.enhanceFontPicker,
                    disabled: state.phase == .running || state.phase.isBusy
                ) { state.saveConfig() }

                Divider().opacity(0.5)

                settingToggleRow(
                    title: "上下文菜单",
                    desc: "按当前选中图层类型（文本 / 多选 / 实例 / 自动布局 / 普通图层）动态切换高频动作，支持创建多个组件与图钉固定",
                    isOn: $state.config.enhanceUi3Toolbar,
                    disabled: state.phase == .running || state.phase.isBusy
                ) { state.saveConfig() }

                Divider().opacity(0.5)

                settingToggleRow(
                    title: "常用插件侧边栏",
                    desc: "紧贴右侧属性面板的快捷插件栏，0ms 原生秒开常用插件与本地开发插件，支持从工具栏一键固定与排序",
                    isOn: $state.config.enhancePluginSidebar,
                    disabled: state.phase == .running || state.phase.isBusy
                ) { state.saveConfig() }
            }
        }
    }

    // MARK: - Tab 3: AI MCP 服务（v4.0.0）

    private var mcpTab: some View {
        VStack(alignment: .leading, spacing: 14) {
            settingsSection(title: "本地 MCP 服务") {
                settingToggleRow(
                    title: "启用本地原生 Figma MCP",
                    desc: "内置 Rust 双协议服务（Streamable HTTP + SSE），零 Node.js 依赖，支持全部国产与海外 AI 客户端",
                    isOn: $state.config.mcpEnabled,
                    disabled: state.phase == .running || state.phase.isBusy
                ) { state.saveConfig() }

                Divider().opacity(0.5)

                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("服务监听端口")
                            .font(.system(size: 13, weight: .medium))
                        Text("与 Bridge 共用固定的本机端口")
                            .font(.system(size: 11))
                            .foregroundStyle(.secondary)
                    }
                    Spacer()
                    Text("127.0.0.1:18456")
                        .font(.system(size: 12, design: .monospaced))
                        .foregroundStyle(.secondary)
                }
            }

            settingsSection(title: "Figma 桥接插件（FigCN Bridge）") {
                HStack(spacing: 10) {
                    Circle()
                        .fill(state.mcpBridgeConnected ? Color.green : (state.mcpServerOnline ? Color.orange : Color.secondary.opacity(0.45)))
                        .frame(width: 9, height: 9)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(mcpStatusTitle)
                            .font(.system(size: 13, weight: .medium))
                        Text(mcpStatusSubtitle)
                            .font(.system(size: 11))
                            .foregroundStyle(.secondary)
                    }
                    Spacer()
                    PillActionButton(
                        title: state.isUpdatingBridgePlugin ? "同步中…" : "更新插件",
                        icon: "arrow.triangle.2.circlepath",
                        disabled: state.isUpdatingBridgePlugin
                    ) {
                        state.managePack("install")
                    }
                    PillActionButton(
                        title: "打开目录",
                        icon: "folder",
                        disabled: state.isUpdatingBridgePlugin
                    ) {
                        state.openBridgePluginFolder()
                    }
                }

                BridgeVersionRow(
                    version: state.mcpServerOnline ? state.mcpVersions : "服务启动后核对运行版本",
                    check: { state.managePack("check") },
                    rollback: { state.managePack("rollback") }
                )
                .disabled(state.isUpdatingBridgePlugin)
                if !state.packStatus.isEmpty {
                    Text(state.packStatus).font(.system(size: 11)).foregroundStyle(.secondary)
                }
                Text("首次从固定目录导入 manifest.json。更新或回退后请重开 Bridge 并刷新工具列表。")
                    .font(.system(size: 11)).foregroundStyle(.secondary)
            }

            settingsSection(title: "快速接入 AI 客户端") {
                HStack(spacing: 10) {
                    VStack(alignment: .leading, spacing: 3) {
                        Text("豆包专用提示词").font(.system(size: 12, weight: .medium))
                        Text(doubaoNote.isEmpty ? "粘贴到豆包的本地工作模式，验证 Figma 连接，无需安装连接器。" : doubaoNote)
                            .font(.caption).foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    Spacer()
                    Button("复制提示词") {
                        let bundle = Bundle.main.bundleURL.pathExtension == "app" ? Bundle.main : Bundle.module
                        guard let url = bundle.url(forResource: "Doubao", withExtension: "md"),
                              let raw = try? String(contentsOf: url, encoding: .utf8), !raw.isEmpty else {
                            doubaoNote = "找不到豆包提示词，请重新安装完整的 FigCN。"
                            return
                        }
                        let text = raw.replacingOccurrences(of: "{{port}}", with: String(state.config.mcpPort))
                        NSPasteboard.general.clearContents()
                        doubaoNote = NSPasteboard.general.setString(text, forType: .string)
                            ? "已复制，请粘贴到豆包的本地工作模式。" : "复制失败，请重试。"
                        DispatchQueue.main.asyncAfter(deadline: .now() + 3) { doubaoNote = "" }
                    }
                    .controlSize(.small)
                }
                Divider()
                HStack(spacing: 6) {
                    ForEach(McpClientPreset.allCases) { preset in
                        let active = selectedMcpPreset == preset
                        Button {
                            selectedMcpPreset = preset
                        } label: {
                            Text(preset.rawValue)
                                .font(.system(size: 11.5, weight: active ? .semibold : .regular))
                                .lineLimit(1)
                                .fixedSize(horizontal: true, vertical: false)
                                .padding(.horizontal, 12)
                                .padding(.vertical, 6)
                                .background(
                                    Capsule(style: .continuous)
                                        .fill(active ? Color.accentColor.opacity(0.2) : Color.primary.opacity(0.055))
                                )
                                .overlay(
                                    Capsule(style: .continuous)
                                        .strokeBorder(active ? Color.accentColor.opacity(0.45) : Color.primary.opacity(0.08), lineWidth: 1)
                                )
                                .foregroundStyle(active ? Color.accentColor : .secondary)
                        }
                        .buttonStyle(.plain)
                    }
                    Spacer(minLength: 0)
                }

                VStack(alignment: .leading, spacing: 0) {
                    HStack(spacing: 8) {
                        Text(selectedMcpPreset.transportBadge)
                            .font(.system(size: 10.5, weight: .medium))
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                            .truncationMode(.tail)
                        Spacer()
                        CircleIconButton(
                            icon: copiedConfigRecently ? "checkmark" : "doc.on.doc",
                            tint: copiedConfigRecently ? .green : .primary,
                            tooltip: copiedConfigRecently ? "已复制" : "复制 \(selectedMcpPreset.rawValue)"
                        ) {
                            state.copyMcpConfig(for: selectedMcpPreset)
                            copiedConfigRecently = true
                            DispatchQueue.main.asyncAfter(deadline: .now() + 1.8) {
                                copiedConfigRecently = false
                            }
                        }
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 7)
                    .background(Color.primary.opacity(0.04))

                    Divider().opacity(0.4)

                    let snippet = Text(selectedMcpPreset.configSnippet(port: state.config.mcpPort, template: state.prompt?.template))
                        .font(.system(size: 11.5, design: .monospaced))
                        .textSelection(.enabled)
                        .padding(12)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    if selectedMcpPreset == .aiPrompt {
                        ScrollView { snippet }.frame(height: 220)
                        Divider()
                        HStack {
                            Text("提示词 v\(state.prompt?.version ?? "1.0.1") · \(state.promptNote)")
                                .foregroundStyle(.secondary)
                            Spacer()
                            if state.prompt?.canRollback == true {
                                Button("回退") { state.refreshPrompt("rollback") }
                            }
                            Button(state.prompt?.pinned == true ? "恢复更新" : "检查更新") {
                                state.refreshPrompt("manual")
                            }
                        }
                        .font(.caption)
                        .controlSize(.small)
                        .disabled(state.promptBusy)
                        .padding(10)
                        .onAppear { state.refreshPrompt() }
                    } else {
                        snippet
                    }
                }
                .background(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .fill(Color.black.opacity(0.24))
                )
                .overlay(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .strokeBorder(Color.primary.opacity(0.08), lineWidth: 1)
                )

                Text("支持搜索图层、检查样式、编辑组件实例和绑定变量。批量改色与重命名默认先预览。")
                    .font(.system(size: 11))
                    .foregroundStyle(.secondary)
            }
        }
    }

    // MARK: - Tab 4: 运行日志

    private var logsTab: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("共 \(state.logs.count) 条内核与代理日志")
                    .font(.system(size: 12))
                    .foregroundStyle(.secondary)
                Spacer()
                PillActionButton(title: "复制日志", icon: "doc.on.doc") {
                    state.copyLogs()
                }
                PillActionButton(title: "清空", icon: "trash") {
                    state.clearLogs()
                }
            }

            ScrollView {
                LazyVStack(alignment: .leading, spacing: 4) {
                    if state.logs.isEmpty {
                        Text("暂无日志，开启服务后将在此实时显示。")
                            .font(.system(size: 12))
                            .foregroundStyle(.tertiary)
                            .padding(.top, 20)
                    } else {
                        ForEach(Array(state.logs.suffix(180).enumerated()), id: \.offset) { _, line in
                            Text(line)
                                .font(.system(size: 11, design: .monospaced))
                                .foregroundStyle(.secondary)
                                .textSelection(.enabled)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                    }
                }
                .padding(12)
            }
            .frame(height: 340)
            .background(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .fill(Color.black.opacity(0.24))
            )
            .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .strokeBorder(Color.primary.opacity(0.08), lineWidth: 1)
            )
        }
    }

    // MARK: - Tab 5: 关于 FigCN

    private var aboutTab: some View {
        VStack(alignment: .leading, spacing: 14) {
            settingsSection(title: "应用信息") {
                HStack(spacing: 12) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("FigCN v\(state.appVersion)")
                            .font(.system(size: 16, weight: .semibold))
                        Text("免费开源的零修改 Figma 全中文汉化、双路智能加速与本地 AI MCP 助手。")
                            .font(.system(size: 12))
                            .foregroundStyle(.secondary)
                    }
                    Spacer()
                    PillActionButton(
                        title: state.isCheckingUpdate ? "检查中…" : "检查更新",
                        icon: "arrow.clockwise",
                        style: .primary,
                        disabled: state.isCheckingUpdate || state.isInstallingUpdate
                    ) {
                        state.checkForUpdates(manual: true)
                    }
                }
                updateDetails
            }

            settingsSection(title: "官网与开源社区") {
                HStack(spacing: 16) {
                    Link(destination: URL(string: "https://figcn.rainforest.org.cn/")!) {
                        Label("官方网站", systemImage: "globe")
                    }
                    Link(destination: URL(string: "https://figcn.rainforest.org.cn/community.html")!) {
                        Label("社区论坛", systemImage: "bubble.left.and.bubble.right")
                    }
                    Link(destination: URL(string: "https://github.com/kailous/FigCN")!) {
                        Label("GitHub 仓库", systemImage: "chevron.left.forwardslash.chevron.right")
                    }
                }
                .font(.system(size: 12.5, weight: .medium))
            }
        }
    }

    @ViewBuilder
    private var updateDetails: some View {
        if state.isInstallingUpdate {
            HStack(spacing: 8) {
                ProgressView().controlSize(.small)
                Text(state.updateProgressText ?? "正在更新…").font(.callout)
            }
        } else if state.isCheckingUpdate {
            HStack(spacing: 8) {
                ProgressView().controlSize(.small)
                Text("正在检查新版本…").font(.callout)
            }
        } else {
            if state.manualUpdateResult == .failed {
                Label("检查更新失败，请稍后重试", systemImage: "exclamationmark.triangle.fill")
                    .font(.callout)
                    .foregroundStyle(.orange)
            }
            if let update = state.availableUpdate {
                Divider()
                HStack(spacing: 10) {
                    Label("发现新版本 v\(update.version)", systemImage: "arrow.down.circle.fill")
                        .font(.headline)
                    Spacer()
                    if update.packageURL != nil {
                        Button("手动下载") { state.openUpdateDownloadPage() }
                            .buttonStyle(.link)
                    }
                    PillActionButton(
                        title: update.packageURL == nil ? "前往下载" : "立即更新",
                        icon: "arrow.down.circle",
                        style: .primary,
                        disabled: false
                    ) {
                        state.installAvailableUpdate()
                    }
                }
                if let notes = update.notes {
                    Text(notes)
                        .font(.callout)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            } else if state.manualUpdateResult == .current {
                Label("当前已是最新版本", systemImage: "checkmark.circle.fill")
                    .font(.callout)
                    .foregroundStyle(.green)
            }
        }
    }

    // MARK: - 复用组件

    private var mcpStatusTitle: String {
        if !state.config.mcpEnabled { return "MCP 服务未开启" }
        if state.phase != .running { return "等待启动 FigCN 主服务" }
        if state.mcpBridgeConnected {
            let suffix = state.mcpBridgeReadOnly ? "（只读保护）" : ""
            return "已连接 Figma 画布\(suffix)"
        }
        return state.mcpServerOnline ? "MCP 已就绪 · 等待 Figma 插件连接" : "MCP 服务启动中…"
    }

    private var mcpStatusSubtitle: String {
        if state.mcpBridgeConnected && !state.mcpBridgeFileName.isEmpty {
            return "当前文件：\(state.mcpBridgeFileName)"
        }
        return "Streamable HTTP: /mcp  ·  SSE: /sse"
    }

    private func inlineNotice(_ text: String) -> some View {
        HStack(spacing: 8) {
            Image(systemName: "info.circle.fill")
                .foregroundStyle(.blue)
            Text(text)
                .font(.system(size: 11.5))
                .foregroundStyle(.secondary)
            Spacer()
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 9)
        .background(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .fill(Color.blue.opacity(0.1))
        )
    }

    private func settingToggleRow(
        title: String,
        desc: String,
        isOn: Binding<Bool>,
        disabled: Bool,
        onChange: (() -> Void)? = nil
    ) -> some View {
        HStack(alignment: .center, spacing: 14) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.system(size: 13, weight: .medium))
                Text(desc)
                    .font(.system(size: 11))
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer()
            Toggle("", isOn: isOn)
                .labelsHidden()
                .toggleStyle(.switch)
                .disabled(disabled)
                .onChange(of: isOn.wrappedValue) { _ in
                    onChange?()
                }
        }
    }

    private func settingsSection<Content: View>(title: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title)
                .font(.system(size: 11.5, weight: .semibold))
                .foregroundStyle(.secondary)
                .padding(.leading, 2)
            VStack(alignment: .leading, spacing: 12) {
                content()
            }
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .fill(Color.primary.opacity(0.038))
            )
            .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .strokeBorder(Color.primary.opacity(0.08), lineWidth: 1)
            )
        }
    }
}

private struct SidebarNavRow: View {
    let tab: SettingsTab
    let isSelected: Bool
    let badgeDot: Color?
    let action: () -> Void
    @State private var hovered = false

    var body: some View {
        Button(action: action) {
            HStack(spacing: 9) {
                Image(systemName: tab.icon)
                    .font(.system(size: 13, weight: .medium))
                    .frame(width: 18, alignment: .center)
                Text(tab.rawValue)
                    .font(.system(size: 13, weight: isSelected ? .semibold : .regular))
                Spacer()
                if let dot = badgeDot {
                    Circle()
                        .fill(dot)
                        .frame(width: 6, height: 6)
                }
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 7.5)
            .background(
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .fill(
                        isSelected
                            ? Color.accentColor.opacity(0.18)
                            : (hovered ? Color.primary.opacity(0.06) : Color.clear)
                    )
            )
            .foregroundStyle(isSelected ? Color.accentColor : .primary)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hovered = $0 }
    }
}

private enum PillButtonStyleKind {
    case primary
    case secondary
}

private struct BridgeVersionRow: View {
    let version: String
    let check: () -> Void
    let rollback: () -> Void

    var body: some View {
        HStack(spacing: 8) {
            Text(version).fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            HStack(spacing: 6) {
                Button("检查更新", action: check)
                Divider().frame(height: 11)
                Button("回退上版", action: rollback)
            }
            .buttonStyle(BridgeTextActionStyle())
            .fixedSize()
        }
        .font(.system(size: 11))
    }
}

private struct BridgeTextActionStyle: ButtonStyle {
    @State private var hovered = false
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .foregroundStyle(hovered && enabled ? Color.primary : Color.secondary)
            .padding(.horizontal, 4)
            .frame(height: 24)
            .contentShape(Rectangle())
            .opacity(configuration.isPressed || !enabled ? 0.5 : 1)
            .onHover { hovered = $0 }
    }
}

private struct PillActionButton: View {
    let title: String
    var icon: String? = nil
    var style: PillButtonStyleKind = .secondary
    var disabled: Bool = false
    let action: () -> Void
    @State private var hovered = false

    var body: some View {
        Button(action: action) {
            HStack(spacing: 5) {
                if let icon {
                    Image(systemName: icon)
                        .font(.system(size: 11, weight: .medium))
                }
                Text(title)
                    .font(.system(size: 12, weight: .medium))
                    .lineLimit(1)
                    .fixedSize(horizontal: true, vertical: false)
            }
            .padding(.horizontal, 13)
            .padding(.vertical, 6)
            .background(
                Capsule(style: .continuous)
                    .fill(backgroundColor)
            )
            .overlay(
                Capsule(style: .continuous)
                    .strokeBorder(borderColor, lineWidth: 1)
            )
            .foregroundStyle(foregroundColor)
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .disabled(disabled)
        .opacity(disabled ? 0.45 : 1)
        .onHover { hovered = $0 }
    }

    private var backgroundColor: Color {
        switch style {
        case .primary:
            return hovered ? Color.accentColor.opacity(0.92) : Color.accentColor
        case .secondary:
            return hovered ? Color.primary.opacity(0.11) : Color.primary.opacity(0.065)
        }
    }

    private var borderColor: Color {
        switch style {
        case .primary:
            return Color.white.opacity(0.16)
        case .secondary:
            return hovered ? Color.primary.opacity(0.18) : Color.primary.opacity(0.1)
        }
    }

    private var foregroundColor: Color {
        switch style {
        case .primary: return .white
        case .secondary: return .primary
        }
    }
}

private struct CircleIconButton: View {
    let icon: String
    var tint: Color = .primary
    var tooltip: String = ""
    let action: () -> Void
    @State private var hovered = false

    var body: some View {
        Button(action: action) {
            Image(systemName: icon)
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(tint)
                .frame(width: 28, height: 28)
                .background(
                    Circle()
                        .fill(hovered ? Color.primary.opacity(0.14) : Color.primary.opacity(0.08))
                )
                .overlay(
                    Circle()
                        .strokeBorder(Color.primary.opacity(hovered ? 0.2 : 0.1), lineWidth: 1)
                )
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .help(tooltip)
        .onHover { hovered = $0 }
    }
}
