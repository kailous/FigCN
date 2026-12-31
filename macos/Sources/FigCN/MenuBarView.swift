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

            if state.certificateWarning {
                HStack(spacing: 8) {
                    Image(systemName: "exclamationmark.shield.fill").foregroundStyle(.orange)
                    Text("证书被拒绝，请重新安装后重启 Figma")
                        .font(.caption)
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer()
                    Button(state.isInstallingCA ? "安装中…" : "重新安装") { state.installCA() }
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

            if let fb = state.actionFeedback {
                feedbackPill(fb)
            }

            Divider()
                .opacity(0.45)

            VStack(spacing: 2) {
                upstreamQuickToggle
                HStack(spacing: 10) {
                    Image(systemName: "shield.checkered")
                        .font(.system(size: 13.5, weight: .medium))
                        .foregroundStyle(state.config.proxyGuardEnabled ? Color.accentColor : .secondary)
                        .frame(width: 18)
                    VStack(alignment: .leading, spacing: 1.5) {
                        Text("代理守护").font(.system(size: 12.5, weight: .medium))
                        Text(state.guardPaused ? "已暂停，重启汉化服务后恢复" : "系统代理被改写时自动重新接管")
                            .font(.system(size: 10.5)).foregroundStyle(.secondary)
                    }
                    Spacer(minLength: 6)
                    Toggle("代理守护", isOn: $state.config.proxyGuardEnabled)
                        .labelsHidden().toggleStyle(.switch).controlSize(.small)
                        .disabled(state.phase == .running || state.phase.isBusy)
                        .onChange(of: state.config.proxyGuardEnabled) { _ in state.saveConfig() }
                }
                .padding(.horizontal, 10)
                .padding(.top, 5)

                VStack(alignment: .leading, spacing: 4) {
                    Text("请勿在其他工具中反复点击「接管系统代理」")
                        .font(.system(size: 10.5))
                        .foregroundStyle(.secondary)
                    if state.config.proxyGuardEnabled {
                        ProxyPortHelp()
                    }
                }
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.leading, 38)
                    .padding(.trailing, 10)
                    .padding(.bottom, 5)
            }

            Divider()
                .opacity(0.45)

            actionRows

            Divider()
                .opacity(0.45)

            footerBar
        }
        .padding(14)
        .frame(width: 312)
    }

    // MARK: - 顶部状态卡片（对标高精 macOS 原生卡片视觉）

    private var statusHeroCard: some View {
        let isRunning = state.phase == .running
        let isHijacked = state.proxyHijacked
        let tintColor: Color = isHijacked ? .orange : (isRunning ? .green : .secondary)

        return VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Image(systemName: isHijacked ? "exclamationmark.triangle.fill" : (isRunning ? "checkmark.circle.fill" : "pause.circle.fill"))
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(isHijacked ? .orange : (isRunning ? Color(red: 0.35, green: 0.88, blue: 0.48) : .secondary))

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

            HStack(spacing: 5) {
                Image(systemName: "clock")
                    .font(.system(size: 11))
                Text(heroSubtitle)
                    .font(.system(size: 11.5))
                    .lineLimit(1)
                    .truncationMode(.tail)
            }
            .foregroundStyle(.secondary)

            // 4 节点状态条（证书 — 代理 — 汉化 — MCP）
            HStack(spacing: 0) {
                stepNode(label: "证书", active: state.caInstalled)
                stepLine(active: state.caInstalled && isRunning)
                stepNode(label: "代理", active: isRunning && !isHijacked)
                stepLine(active: isRunning && !isHijacked)
                stepNode(label: "汉化", active: isRunning)
                stepLine(active: isRunning && state.config.mcpEnabled && state.mcpServerOnline)
                stepNode(
                    label: "MCP",
                    active: isRunning && state.config.mcpEnabled && (state.mcpBridgeConnected || state.mcpServerOnline),
                    muted: !state.config.mcpEnabled
                )
            }
            .padding(.top, 2)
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
        if state.proxyHijacked { return "系统代理已被接管" }
        switch state.phase {
        case .running: return "运行中 · 已就绪"
        case .starting: return "正在启动…"
        case .stopping: return "正在停止…"
        case .idle: return "未启动 · 待机中"
        case .error: return "运行异常"
        }
    }

    private var heroSubtitle: String {
        if case .error(let msg) = state.phase { return msg }
        if state.phase == .running {
            var parts = ["127.0.0.1:\(state.config.port)"]
            if state.config.upstreamEnabled, !state.config.upstream.isEmpty {
                parts.append("已串联上游")
            }
            if state.config.fastDirectEnabled { parts.append("智能加速") }
            if state.config.mcpEnabled {
                parts.append(state.mcpBridgeConnected ? "MCP 已连 Figma" : (state.mcpServerOnline ? "MCP 就绪" : "MCP 等待响应"))
            }
            return parts.joined(separator: " · ")
        }
        if let speed = state.lastSpeedtestLabel, !speed.isEmpty {
            return speed
        }
        return "点击下方「开启汉化服务」即可使用"
    }

    private func stepNode(label: String, active: Bool, muted: Bool = false) -> some View {
        VStack(spacing: 4) {
            Image(systemName: active ? "checkmark.circle.fill" : "circle")
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(
                    active
                        ? Color(red: 0.35, green: 0.88, blue: 0.48)
                        : (muted ? Color.secondary.opacity(0.35) : Color.secondary.opacity(0.6))
                )
            Text(label)
                .font(.system(size: 10.5, weight: .medium))
                .foregroundStyle(active ? .primary : (muted ? .tertiary : .secondary))
        }
        .frame(width: 34)
    }

    private func stepLine(active: Bool) -> some View {
        Rectangle()
            .fill(active ? Color(red: 0.35, green: 0.88, blue: 0.48).opacity(0.75) : Color.primary.opacity(0.12))
            .frame(height: 1.5)
            .padding(.bottom, 16)
    }

    // MARK: - 快捷串联代理开关（兼容 Surge 增强模式 / Clash TUN 等不写系统代理的场景）

    private var upstreamQuickToggle: some View {
        let locked = state.phase == .running || state.phase.isBusy || state.isDetectingUpstream
        return HStack(spacing: 10) {
            Image(systemName: "network")
                .font(.system(size: 13.5, weight: .medium))
                .foregroundStyle(state.config.upstreamEnabled ? Color.accentColor : .secondary)
                .frame(width: 18, alignment: .center)

            VStack(alignment: .leading, spacing: 1.5) {
                Text("串联本地代理工具")
                    .font(.system(size: 12.5, weight: .medium))
                    .foregroundStyle(.primary)
                Text(state.upstreamSubtitle)
                    .font(.system(size: 10.5))
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .truncationMode(.tail)
            }

            Spacer(minLength: 6)

            Toggle("", isOn: Binding(
                get: { state.config.upstreamEnabled },
                set: { state.toggleUpstream($0) }
            ))
            .labelsHidden()
            .toggleStyle(.switch)
            .controlSize(.small)
            .disabled(locked)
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
                disabled: state.phase.isBusy || state.isDetectingUpstream || state.isRestoringProxy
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
                title: "清理 Figma 缓存",
                disabled: false
            ) {
                state.clearFigmaCache()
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
            Text("其他代理工具修改了系统代理")
                .font(.caption)
            Spacer()
            Button("重新接管") { state.reclaimSystemProxy() }
                .buttonStyle(.borderedProminent)
                .controlSize(.mini)
        }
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

struct ProxyPortHelp: View {
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        Text("网页打不开？请查看代理工具的端口号，再到 FigCN 设置中核对「上游代理」的端口号。两边应一致，也可以点「重新侦测」自动匹配。")
            .font(.system(size: 11))
            .foregroundStyle(scheme == .dark
                ? Color(red: 1, green: 0.84, blue: 0.51)
                : Color(red: 0.51, green: 0.33, blue: 0.02))
            .fixedSize(horizontal: false, vertical: true)
    }
}
