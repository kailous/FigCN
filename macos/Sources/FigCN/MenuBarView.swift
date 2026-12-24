import AppKit
import SwiftUI

struct MenuBarView: View {
    @ObservedObject var state: AppState

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            headerSection

            if let update = state.availableUpdate {
                updateBanner(update)
            }

            if state.hasLeftoverBackup {
                alertBanner(
                    text: "检测到上次异常退出未恢复系统代理",
                    buttonTitle: "立即恢复",
                    tint: .orange
                ) {
                    state.restoreSystemProxyManually()
                }
            }

            if !state.caInstalled {
                alertBanner(
                    text: "根证书尚未受信任，Figma 将提示不安全连接",
                    buttonTitle: "安装证书",
                    tint: .red
                ) {
                    state.installCA()
                }
            }

            if state.proxyHijacked {
                alertBanner(
                    text: "系统代理已被其他工具接管",
                    buttonTitle: "重新接管",
                    tint: .yellow
                ) {
                    state.reclaimSystemProxy()
                }
            }

            if let banner = state.statusBanner {
                Text(banner)
                    .font(.caption)
                    .foregroundStyle(.red)
                    .fixedSize(horizontal: false, vertical: true)
            }

            Divider()

            upstreamSection

            fastDirectSection

            enhanceSection

            launchAtLoginSection

            listenSection

            Divider()

            actionsSection

            if let feedback = state.actionFeedback {
                feedbackBanner(feedback)
            }

            if state.showLogs {
                logSection
            }

            Divider()

            footerSection
        }
        .padding(14)
        .frame(width: 340)
    }

    private var headerSection: some View {
        HStack(spacing: 10) {
            if let iconImage = Self.loadAppLogo() {
                Image(nsImage: iconImage)
                    .resizable()
                    .interpolation(.high)
                    .frame(width: 32, height: 32)
                    .clipShape(RoundedRectangle(cornerRadius: 7, style: .continuous))
            }
            VStack(alignment: .leading, spacing: 2) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text("FigCN")
                        .font(.headline)
                    Text("v\(state.appVersion)")
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                }
                Text("Figma 汉化代理助手")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Spacer()
            HStack(spacing: 6) {
                Circle()
                    .fill(statusColor)
                    .frame(width: 8, height: 8)
                Text(state.phase.label)
                    .font(.caption.weight(.medium))
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 4)
            .background(Color.secondary.opacity(0.12), in: Capsule())
        }
    }

    private static func loadAppLogo() -> NSImage? {
        if let url = Bundle.main.url(forResource: "icon", withExtension: "icns"),
           let img = NSImage(contentsOf: url) {
            return img
        }
        return NSApplication.shared.applicationIconImage
    }

    private var statusColor: Color {
        switch state.phase {
        case .idle: return .secondary
        case .starting, .stopping: return .orange
        case .running: return state.proxyHijacked ? .yellow : .green
        case .error: return .red
        }
    }

    private var upstreamSection: some View {
        VStack(alignment: .leading, spacing: 6) {
            Toggle("使用上游代理", isOn: Binding(
                get: { state.config.upstreamEnabled },
                set: { state.toggleUpstream($0) }
            ))
            .disabled(state.phase == .running || state.phase.isBusy)

            HStack(spacing: 6) {
                TextField("代理地址，如 127.0.0.1:7890", text: $state.config.upstream)
                    .textFieldStyle(.roundedBorder)
                    .disabled(!state.config.upstreamEnabled || state.phase == .running)
                    .onChange(of: state.config.upstream) { _ in
                        state.saveConfig()
                    }

                Button {
                    state.detectUpstream()
                } label: {
                    if state.isDetectingUpstream {
                        ProgressView().controlSize(.small)
                    } else {
                        Text("侦测")
                    }
                }
                .disabled(!state.config.upstreamEnabled || state.isDetectingUpstream || state.phase == .running)
            }
        }
    }

    private var fastDirectSection: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 6) {
                Toggle("Figma 智能加速（自动择优）", isOn: $state.config.fastDirectEnabled)
                    .disabled(state.phase == .running || state.phase.isBusy)
                    .onChange(of: state.config.fastDirectEnabled) { _ in
                        state.saveConfig()
                    }
                Spacer()
                Button {
                    state.runSpeedtest()
                } label: {
                    if state.isTestingSpeed {
                        ProgressView().controlSize(.small)
                    } else {
                        Text("测速")
                    }
                }
                .disabled(state.isTestingSpeed)
            }

            if let label = state.lastSpeedtestLabel {
                Text("当前择优：\(label)")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            } else if state.config.upstreamEnabled && state.config.fastDirectEnabled {
                Text("对比直连与上游代理速度，按域名自动选更快路径")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            }
        }
    }

    private var enhanceSection: some View {
        VStack(alignment: .leading, spacing: 5) {
            Text("增强功能（规则远程热更新）")
                .font(.caption)
                .foregroundStyle(.secondary)

            HStack(spacing: 10) {
                Toggle("中文搜插件", isOn: $state.config.enhancePluginSearch)
                    .disabled(state.phase == .running || state.phase.isBusy)
                    .onChange(of: state.config.enhancePluginSearch) { _ in state.saveConfig() }
                    .help("代理层将插件搜索中文关键词自动映射为英文")

                Toggle("中文字体", isOn: $state.config.enhanceFontPicker)
                    .disabled(state.phase == .running || state.phase.isBusy)
                    .onChange(of: state.config.enhanceFontPicker) { _ in state.saveConfig() }
                    .help("字体中文名显示、中文/拼音搜索候选与常用字体收藏")

                Toggle("上下文菜单", isOn: $state.config.enhanceUi3Toolbar)
                    .disabled(state.phase == .running || state.phase.isBusy)
                    .onChange(of: state.config.enhanceUi3Toolbar) { _ in state.saveConfig() }
                    .help("按选中图层类型动态切换的画布上下文快捷菜单")
            }
            .toggleStyle(.checkbox)
            .font(.caption)
        }
    }

    private var launchAtLoginSection: some View {
        HStack {
            Toggle("开机自启动", isOn: Binding(
                get: { state.config.launchAtLogin },
                set: { state.toggleLaunchAtLogin($0) }
            ))
            .font(.caption)
            Spacer()
            if state.config.launchAtLogin {
                Text("开机自动开启代理")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            }
        }
    }

    private var listenSection: some View {
        HStack(spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                Text("监听地址").font(.caption).foregroundStyle(.secondary)
                TextField("127.0.0.1", text: $state.config.listenHost)
                    .textFieldStyle(.roundedBorder)
                    .disabled(state.phase == .running || state.phase.isBusy)
                    .onChange(of: state.config.listenHost) { _ in state.saveConfig() }
            }
            VStack(alignment: .leading, spacing: 2) {
                Text("端口").font(.caption).foregroundStyle(.secondary)
                TextField("8080", value: $state.config.port, format: .number.grouping(.never))
                    .textFieldStyle(.roundedBorder)
                    .frame(width: 80)
                    .disabled(state.phase == .running || state.phase.isBusy)
                    .onChange(of: state.config.port) { _ in state.saveConfig() }
            }
        }
    }

    private var actionsSection: some View {
        VStack(spacing: 8) {
            Button {
                if state.phase == .running {
                    state.stopProxy()
                } else {
                    state.startProxy()
                }
            } label: {
                HStack {
                    Image(systemName: state.phase == .running ? "stop.circle.fill" : "play.circle.fill")
                    Text(state.phase == .running ? "停止代理并恢复网络" : "启动汉化代理")
                }
                .frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .tint(state.phase == .running ? .red : .accentColor)
            .disabled(state.phase.isBusy)

            HStack(spacing: 8) {
                Button {
                    state.installCA()
                } label: {
                    HStack(spacing: 5) {
                        if state.isInstallingCA {
                            ProgressView().controlSize(.small)
                        }
                        Text(state.isInstallingCA ? "安装中…" : (state.caInstalled ? "重装证书" : "安装证书"))
                    }
                    .frame(maxWidth: .infinity)
                }
                .disabled(state.isInstallingCA)

                Button {
                    state.updateLanguageCache()
                } label: {
                    HStack(spacing: 5) {
                        if state.isUpdatingLanguageCache {
                            ProgressView().controlSize(.small)
                        }
                        Text(state.isUpdatingLanguageCache ? "更新中…" : "更新语言包")
                    }
                    .frame(maxWidth: .infinity)
                }
                .disabled(state.isUpdatingLanguageCache)
            }

            HStack(spacing: 8) {
                Button {
                    state.clearFigmaCache()
                } label: {
                    Text("清理 Figma 缓存")
                        .frame(maxWidth: .infinity)
                }

                Button {
                    state.restoreSystemProxyManually()
                } label: {
                    HStack(spacing: 5) {
                        if state.isRestoringProxy {
                            ProgressView().controlSize(.small)
                        }
                        Text(state.isRestoringProxy ? "恢复中…" : "恢复系统代理")
                    }
                    .frame(maxWidth: .infinity)
                }
                .disabled(state.isRestoringProxy)
            }
        }
        .controlSize(.regular)
    }

    private var logSection: some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(spacing: 8) {
                Text("运行日志 (\(state.logs.count))")
                    .font(.caption2.weight(.medium))
                    .foregroundStyle(.secondary)
                Spacer()
                Button {
                    state.copyLogs()
                } label: {
                    HStack(spacing: 3) {
                        Image(systemName: "doc.on.doc")
                            .font(.system(size: 10))
                        Text("复制日志")
                    }
                }
                .buttonStyle(.borderless)
                .font(.caption2)
                .disabled(state.logs.isEmpty)

                Button("清空") {
                    state.clearLogs()
                }
                .buttonStyle(.borderless)
                .font(.caption2)
                .foregroundStyle(.secondary)
                .disabled(state.logs.isEmpty)
            }

            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 3) {
                        ForEach(Array(state.logs.enumerated()), id: \.offset) { idx, line in
                            Text(line)
                                .font(.system(size: 10.5, design: .monospaced))
                                .foregroundStyle(.secondary)
                                .textSelection(.enabled)
                                .id(idx)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(6)
                }
                .frame(height: 130)
                .background(Color(NSColor.textBackgroundColor).opacity(0.6), in: RoundedRectangle(cornerRadius: 6))
                .onChange(of: state.logs.count) { count in
                    if count > 0 {
                        proxy.scrollTo(count - 1, anchor: .bottom)
                    }
                }
            }
        }
    }

    private var footerSection: some View {
        HStack(spacing: 6) {
            Button(state.showLogs ? "隐藏日志" : "查看日志") {
                state.showLogs.toggle()
            }
            .buttonStyle(.plain)
            .font(.caption)
            .foregroundStyle(.secondary)

            if !state.logs.isEmpty {
                Text("·").foregroundStyle(.tertiary)
                Button("复制日志") {
                    state.copyLogs()
                }
                .buttonStyle(.plain)
                .font(.caption)
                .foregroundStyle(.secondary)
            }

            Spacer()

            Button(state.isCheckingUpdate ? "检查中…" : "检查更新") {
                state.checkForUpdates(manual: true)
            }
            .buttonStyle(.plain)
            .font(.caption)
            .foregroundStyle(.secondary)
            .disabled(state.isCheckingUpdate)

            Text("·").foregroundStyle(.tertiary)

            Button("钥匙串") {
                CertManager.openKeychainAccess()
            }
            .buttonStyle(.plain)
            .font(.caption)
            .foregroundStyle(.secondary)

            Text("·").foregroundStyle(.tertiary)

            Button("退出") {
                state.quitApp()
            }
            .buttonStyle(.plain)
            .font(.caption)
            .foregroundStyle(.secondary)
        }
    }

    private func updateBanner(_ update: UpdateInfo) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Image(systemName: "arrow.down.circle.fill")
                    .foregroundStyle(.blue)
                    .font(.caption)
                Text("发现新版本 v\(update.version)")
                    .font(.caption.weight(.semibold))
                Spacer()
                if state.isInstallingUpdate {
                    ProgressView().controlSize(.small)
                } else {
                    Button("立即更新") {
                        state.installAvailableUpdate()
                    }
                    .buttonStyle(.borderedProminent)
                    .controlSize(.small)

                    Button("网页") {
                        state.openUpdateDownloadPage()
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)

                    Button {
                        state.dismissAvailableUpdate()
                    } label: {
                        Image(systemName: "xmark")
                            .font(.system(size: 9, weight: .semibold))
                            .foregroundStyle(.secondary)
                    }
                    .buttonStyle(.plain)
                    .help("忽略此版本")
                }
            }
            if let progress = state.updateProgressText, state.isInstallingUpdate {
                Text(progress)
                    .font(.caption2)
                    .foregroundStyle(.blue)
            } else if let notes = update.notes, !notes.isEmpty {
                Text(notes)
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(8)
        .background(Color.blue.opacity(0.14), in: RoundedRectangle(cornerRadius: 8))
    }

    private func feedbackBanner(_ feedback: ActionFeedback) -> some View {
        let iconName: String
        let tint: Color
        switch feedback.tone {
        case .success:
            iconName = "checkmark.circle.fill"
            tint = .green
        case .info:
            iconName = "info.circle.fill"
            tint = .blue
        case .error:
            iconName = "exclamationmark.triangle.fill"
            tint = .red
        }

        return HStack(alignment: .center, spacing: 6) {
            Image(systemName: iconName)
                .foregroundStyle(tint)
                .font(.caption)
            Text(feedback.message)
                .font(.caption)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 4)
            Button {
                state.dismissFeedback()
            } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 9, weight: .semibold))
                    .foregroundStyle(.secondary)
            }
            .buttonStyle(.plain)
        }
        .padding(.horizontal, 9)
        .padding(.vertical, 7)
        .background(tint.opacity(0.14), in: RoundedRectangle(cornerRadius: 8))
    }

    private func alertBanner(text: String, buttonTitle: String, tint: Color, action: @escaping () -> Void) -> some View {
        HStack(spacing: 8) {
            Text(text)
                .font(.caption)
                .fixedSize(horizontal: false, vertical: true)
            Spacer()
            Button(buttonTitle, action: action)
                .buttonStyle(.bordered)
                .controlSize(.small)
        }
        .padding(8)
        .background(tint.opacity(0.15), in: RoundedRectangle(cornerRadius: 8))
    }
}
