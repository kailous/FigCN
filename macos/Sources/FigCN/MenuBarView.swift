import AppKit
import SwiftUI

struct MenuBarView: View {
    @ObservedObject var state: AppState

    var body: some View {
        VStack(spacing: 12) {
            statusHeroCard

            if state.hasLeftoverBackup && state.phase != .running {
                HStack(spacing: 8) {
                    Text("上次代理设置未恢复")
                        .font(.caption)
                    Spacer()
                    Button(state.isRestoringProxy ? "恢复中…" : "恢复系统代理") {
                        state.restoreSystemProxyManually()
                    }
                    .controlSize(.small)
                    .disabled(state.isRestoringProxy || state.phase.isBusy || state.isDetectingUpstream)
                }
                .padding(10)
                .background(.orange.opacity(0.12), in: RoundedRectangle(cornerRadius: 9))
            }

            if !state.caInstalled || state.certificateWarning {
                HStack(spacing: 8) {
                    Image(systemName: "exclamationmark.shield.fill").foregroundStyle(.orange)
                    Text(state.certificateWarning ? "证书被拒绝，请重新安装后重启 Figma" : "请先安装并信任本地证书")
                        .font(.caption)
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer()
                    Button(state.isInstallingCA ? "安装中…" : (state.caInstalled ? "重新安装" : "安装证书")) { state.installCA() }
                        .controlSize(.small)
                        .disabled(state.isInstallingCA)
                }
                .padding(10)
                .background(.orange.opacity(0.12), in: RoundedRectangle(cornerRadius: 9))
            }

            if let update = state.availableUpdate {
                updateBanner(update)
            }

            if state.proxyHijacked {
                hijackBanner
            }

            if state.showProxyReminder && !state.proxyHijacked {
                VStack(alignment: .leading, spacing: 5) {
                    HStack {
                        Text(ProxyNotificationManager.keepTitle).font(.system(size: 12, weight: .semibold))
                        Spacer()
                        Button("知道了") { state.showProxyReminder = false }
                            .controlSize(.small)
                    }
                    Text(ProxyNotificationManager.keepBody)
                        .font(.caption)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(10)
                .background(.orange.opacity(0.12), in: RoundedRectangle(cornerRadius: 9))
            }

            if let fb = state.actionFeedback, !state.showProxyReminder || fb.tone != .success {
                feedbackPill(fb)
            }

            Divider()
                .opacity(0.45)

            upstreamQuickToggle

            Divider()
                .opacity(0.45)

            actionRows

            Divider()
                .opacity(0.45)

            footerBar
        }
        .padding(14)
        .frame(width: 312)
        .onAppear { state.inspectStartup() }
    }

    // MARK: - 顶部状态卡片（对标高精 macOS 原生卡片视觉）

    private var statusHeroCard: some View {
        let isRunning = state.phase == .running
        let isHijacked = state.proxyHijacked
        let trusted = state.caInstalled && !state.certificateWarning
        let connected = isRunning && !isHijacked && !state.reclaiming && trusted && !state.networkUnavailable
        let confirmed = connected && state.translation.stage == .chinese
        let tintColor: Color = confirmed ? .green : (isRunning ? .orange : .secondary)

        return VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Image(systemName: confirmed ? "checkmark.circle.fill" : (isRunning ? "info.circle.fill" : "pause.circle.fill"))
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(tintColor)

                Text(heroTitle)
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(.primary)

                Spacer()

                Text("v\(state.appVersion)")
                    .font(.system(size: 11, weight: .medium, design: .monospaced))
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .background(
                        RoundedRectangle(cornerRadius: 6, style: .continuous)
                            .fill(Color.primary.opacity(0.08))
                    )
            }

            Text(heroSubtitle)
                .font(.system(size: 11.5))
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)

            HStack(spacing: 0) {
                stepNode(label: "证书", active: trusted)
                stepLine(active: connected)
                stepNode(label: "代理", active: isRunning && !isHijacked && !state.reclaiming)
                stepLine(active: confirmed)
                stepNode(label: "汉化", active: confirmed)
            }
            if state.networkUnavailable && !isHijacked {
                Button(state.checkingNetwork ? "正在检查…" : "重新检查网络") { state.scheduleNetworkCheck(after: 0) }
                    .controlSize(.small)
                    .disabled(state.checkingNetwork)
            } else if connected && state.translation.allowsRepair {
                Button(state.repairing ? "正在处理…" : "仍是英文？修复桌面端…") {
                    state.repairFigma(reopen: true)
                }
                .controlSize(.small)
                .disabled(state.repairing)
            }
        }
        .padding(14)
        .background(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .fill(tintColor.opacity(isRunning || isHijacked ? 0.14 : 0.06))
        )
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .strokeBorder(tintColor.opacity(isRunning || isHijacked ? 0.38 : 0.14), lineWidth: 1)
        )
    }

    private var heroTitle: String {
        if state.reclaiming { return "正在适配新网络" }
        if state.proxyHijacked { return "系统代理已被接管" }
        if state.networkUnavailable { return "暂时连不上 Figma" }
        switch state.phase {
        case .running: return !state.caInstalled || state.certificateWarning ? "请检查本地证书" : state.translation.title
        case .starting: return "正在启动…"
        case .stopping: return "正在停止…"
        case .idle: return "未启动 · 待机中"
        case .error: return "运行异常"
        }
    }

    private var heroSubtitle: String {
        if case .error(let msg) = state.phase { return msg }
        if state.phase == .running {
            if state.reclaiming { return "正在确认 Figma 连接，验证通过后再恢复汉化。" }
            if state.proxyHijacked { return "已保留当前网络，汉化可能暂时失效。" }
            if state.networkUnavailable { return "请检查网络或代理。连接恢复后会自动继续汉化。" }
            if state.certificateWarning || !state.caInstalled { return "安装后请完全退出 Figma 再打开。" }
            if state.translation.stage == .chinese {
                return "\(state.config.listenHost):\(state.config.port) · " + (state.config.fastDirectEnabled ? "智能加速" : "标准连接")
            }
            return state.translation.hint(wasOpen: state.figmaWasOpen)
        }
        if state.phase.isBusy { return "正在处理系统代理，请稍候…" }
        if !state.caInstalled { return "安装证书后即可开启汉化服务。" }
        if state.figmaWasOpen { return "Figma 已打开。开启服务后请按 ⌘Q 退出再打开。" }
        return state.hasFigmaCache ? "检测到桌面缓存。开启服务后若仍是英文，可在此修复。" : "开启汉化服务，再打开 Figma 或刷新网页。"
    }

    private func stepNode(label: String, active: Bool) -> some View {
        VStack(spacing: 4) {
            Image(systemName: active ? "checkmark.circle.fill" : "circle")
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(
                    active
                        ? Color(red: 0.35, green: 0.88, blue: 0.48)
                        : Color.secondary.opacity(0.6)
                )
            Text(label)
                .font(.system(size: 10.5, weight: .medium))
                .foregroundStyle(active ? .primary : .secondary)
        }
        .frame(width: 34)
    }

    private func stepLine(active: Bool) -> some View {
        Rectangle()
            .fill(active ? Color(red: 0.35, green: 0.88, blue: 0.48).opacity(0.75) : Color.primary.opacity(0.12))
            .frame(height: 1.5)
            .padding(.bottom, 16)
    }

    // MARK: - 智能网络适配

    private var upstreamQuickToggle: some View {
        let locked = state.phase == .running || state.phase.isBusy || state.isDetectingUpstream
        return HStack(spacing: 10) {
            Image(systemName: "network")
                .font(.system(size: 13.5, weight: .medium))
                .foregroundStyle(state.config.proxyMode == .automatic ? Color.accentColor : .secondary)
                .frame(width: 18, alignment: .center)

            VStack(alignment: .leading, spacing: 1.5) {
                Text("智能网络适配")
                    .font(.system(size: 12.5, weight: .medium))
                    .foregroundStyle(.primary)
                Text(state.upstreamSubtitle)
                    .font(.system(size: 10.5))
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }

            Spacer(minLength: 6)

            if state.phase != .running {
                Toggle("智能网络适配", isOn: Binding(
                    get: { state.config.proxyMode == .automatic },
                    set: { state.selectProxyMode($0 ? .automatic : .direct) }
                ))
                .labelsHidden()
                .toggleStyle(.switch)
                .controlSize(.small)
                .disabled(locked)
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 5)
    }

    // MARK: - 主操作行（极简原生菜单项）

    private var actionRows: some View {
        VStack(spacing: 2) {
            MenuActionRow(
                icon: state.phase == .running ? "stop.circle" : "play.circle",
                title: state.phase == .running ? "停止汉化服务" : (state.phase.isBusy ? state.phase.label : "开启汉化服务"),
                disabled: state.phase.isBusy || state.isDetectingUpstream || state.isRestoringProxy || state.repairing || (state.phase != .running && !state.caInstalled)
            ) {
                if state.phase == .running {
                    state.stopProxy()
                } else {
                    state.startProxy()
                }
            }

            MenuActionRow(
                icon: "arrow.triangle.2.circlepath",
                title: state.isUpdatingLanguageCache ? "正在更新语言包…" : "更新语言包",
                disabled: state.isUpdatingLanguageCache
            ) {
                state.updateLanguageCache()
            }

            MenuActionRow(
                icon: "bolt.shield",
                title: state.isTestingSpeed ? "正在测速优选节点…" : "测速并优选节点",
                disabled: state.isTestingSpeed
            ) {
                state.runSpeedtest()
            }

            MenuActionRow(
                icon: "trash",
                title: "清理 Figma 缓存…",
                disabled: state.repairing || state.phase.isBusy || state.isDetectingUpstream
            ) {
                state.repairFigma(reopen: false)
            }

            if state.config.mcpEnabled {
                MenuActionRow(
                    icon: "cpu",
                    title: state.mcpBridgeConnected ? "AI MCP · 已连接 Figma" : "AI MCP 配置与桥接…",
                    disabled: false
                ) {
                    AppDelegate.shared.openSettingsWindow(initialTab: .mcp)
                }
            }
        }
    }

    // MARK: - 底部栏（设置… | 退出 ⌘Q）

    private var footerBar: some View {
        HStack {
            Button {
                AppDelegate.shared.openSettingsWindow(initialTab: .general)
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: "gearshape")
                        .font(.system(size: 13))
                    Text("设置…")
                        .font(.system(size: 13))
                }
                .padding(.horizontal, 6)
                .padding(.vertical, 4)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .foregroundStyle(.primary)

            Spacer()

            Button {
                state.quitApp()
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: "power")
                        .font(.system(size: 13))
                    Text("退出")
                        .font(.system(size: 13))
                    Text("⌘Q")
                        .font(.system(size: 11, design: .rounded))
                        .foregroundStyle(.tertiary)
                }
                .padding(.horizontal, 6)
                .padding(.vertical, 4)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .foregroundStyle(.primary)
            .keyboardShortcut("q", modifiers: .command)
        }
    }

    // MARK: - 轻量辅助提示条

    private func updateBanner(_ update: UpdateInfo) -> some View {
        HStack(spacing: 8) {
            Image(systemName: "arrow.down.circle.fill")
                .foregroundStyle(.blue)
            Text("发现新版 v\(update.version)")
                .font(.caption.weight(.medium))
            Spacer()
            Button(state.isInstallingUpdate ? "更新中…" : "立即更新") {
                state.installAvailableUpdate()
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.mini)
            .disabled(state.isInstallingUpdate || state.isCheckingUpdate)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 7)
        .background(
            RoundedRectangle(cornerRadius: 9, style: .continuous)
                .fill(Color.blue.opacity(0.12))
        )
    }

    private var hijackBanner: some View {
        HStack(spacing: 8) {
            Button("恢复汉化") { state.reclaimSystemProxy() }
                .buttonStyle(.borderedProminent)
            Spacer()
            Button("保持当前网络") { state.ignoreCurrentHijack() }
        }
        .disabled(state.reclaiming)
        .controlSize(.small)
        .padding(.horizontal, 10)
        .padding(.vertical, 7)
        .background(
            RoundedRectangle(cornerRadius: 9, style: .continuous)
                .fill(Color.orange.opacity(0.14))
        )
    }

    private func feedbackPill(_ fb: ActionFeedback) -> some View {
        HStack(spacing: 6) {
            Image(systemName: fb.tone == .error ? "xmark.circle.fill" : (fb.tone == .success ? "checkmark.circle.fill" : "info.circle.fill"))
                .font(.system(size: 11.5))
                .foregroundStyle(fb.tone == .error ? .red : (fb.tone == .success ? .green : .blue))
            Text(fb.message)
                .font(.caption)
                .lineLimit(2)
            Spacer()
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .background(
            RoundedRectangle(cornerRadius: 8, style: .continuous)
                .fill(Color.primary.opacity(0.06))
        )
    }
}

private struct MenuActionRow: View {
    let icon: String
    let title: String
    let disabled: Bool
    let action: () -> Void
    @State private var hovered = false

    var body: some View {
        Button(action: action) {
            HStack(spacing: 10) {
                Image(systemName: icon)
                    .font(.system(size: 13.5, weight: .medium))
                    .frame(width: 18, alignment: .center)
                Text(title)
                    .font(.system(size: 13, weight: .medium))
                Spacer()
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 7.5)
            .background(
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .fill(hovered && !disabled ? Color.primary.opacity(0.08) : Color.clear)
            )
            .foregroundStyle(disabled ? .tertiary : .primary)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(disabled)
        .onHover { hovered = $0 }
    }
}
