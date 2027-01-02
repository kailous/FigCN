import AppKit
import Foundation
import SwiftUI
import ProxyPolicy

@MainActor
final class AppState: ObservableObject {
    @Published var settingsTab: SettingsTab = .general
    @Published var phase: ProxyPhase = .idle
    @Published var config: AppConfig = AppConfig()
    @Published var logs: [String] = []
    @Published var caInstalled: Bool = CertManager.isCATrusted
    @Published private(set) var certificateWarning = false
    private var certificateFailures = CertificateFailureMonitor()
    @Published var proxyHijacked: Bool = false
    @Published var hasLeftoverBackup: Bool = false
    @Published var upstreamHint: String?
    @Published var isDetectingUpstream: Bool = false
    @Published var translation = TranslationCheck()
    @Published var figmaWasOpen = false
    @Published var hasFigmaCache = false
    @Published var repairing = false
    @Published private(set) var detectedUpstream = ""
    @Published private(set) var networkRoute: NetworkRoute?
    @Published private(set) var checkingNetwork = false
    @Published private(set) var networkUnavailable = false
    private var networkTask: Task<Void, Never>?
    private var networkEpoch = 0
    private var retryDelay = 5
    private var loginTask: Task<Void, Never>?
    private var loginRetries = 0
    private var wakeObserver: NSObjectProtocol?
    private var previewSnapshot: SystemProxySnapshot?
    private var startPending = false
    private var shuttingDown = false
    @Published var isInstallingCA: Bool = false
    @Published var isUpdatingLanguageCache: Bool = false
    @Published var isRestoringProxy: Bool = false
    @Published var isTestingSpeed: Bool = false
    @Published var lastSpeedtestLabel: String?
    @Published var actionFeedback: ActionFeedback?
    @Published var statusBanner: String?
    @Published var showLogs: Bool = false
    enum ManualUpdateResult { case current, failed }
    @Published private(set) var manualUpdateResult: ManualUpdateResult?
    @Published var availableUpdate: UpdateInfo?
    @Published var isCheckingUpdate: Bool = false
    @Published var isInstallingUpdate: Bool = false
    @Published var updateProgressText: String?
    @Published var mcpServerOnline: Bool = false
    @Published var mcpVersions = ""
    @Published var packStatus = ""
    @Published var mcpBridgeConnected: Bool = false
    @Published var mcpBridgeFileName: String = ""
    @Published var mcpBridgeReadOnly: Bool = false
    @Published var isUpdatingBridgePlugin: Bool = false

    var appVersion: String {
        Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "4.2.7"
    }

    private let coreManager = CoreProcessManager()
    private let proxyWatcher = SystemProxyWatcher()
    private var configSaveWorkItem: DispatchWorkItem?
    private var feedbackDismissWorkItem: DispatchWorkItem?
    private var hijackDebounceWorkItem: DispatchWorkItem?
    private var workspaceObserver: NSObjectProtocol?
    private var updateCheckTimer: Timer?
    private var mcpHealthTimer: Timer?
    private var hijackMutedForCurrentSession = false
    @Published private(set) var guardPaused = false
    private var upstreamFailures = UpstreamFailures()
    @Published private var conflictReason: String?
    @Published var showProxyReminder = false
    private var conflicts = ProxyConflictWindow()
    private var serviceID = UUID()
    @Published private(set) var reclaiming = false
    private var lastHijackNotificationDate: Date?
    private var lastNotifiedUpdateVersion: String?

    private static let hijackDebounceInterval: TimeInterval = 3
    private static let hijackNotifyCooldown: TimeInterval = 60
    private static let figmaReminderCooldown: TimeInterval = 15 * 60
    private static let ignoredUpdateVersionKey = "FigCN.ignoredUpdateVersion"
    private static let updateCheckInterval: TimeInterval = 12 * 3600

    private var configFileURL: URL {
        let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first!
        return appSupport.appendingPathComponent("FigCN/config.json")
    }

    @Published var prompt: PromptUpdate?
    @Published var promptNote = ""
    @Published var promptBusy = false

    init() {
        loadConfig()
        config.launchAtLogin = LaunchAtLoginManager.isEnabled
        managePack("ensure")
        refreshPrompt()
        loadCachedSpeedSummary()
        checkLeftoverBackupOnLaunch()
        inspectStartup()
        startProxyWatcher()
        startFigmaActivationWatcher()
        startPeriodicUpdateChecks()
        autoStartProxyIfNeeded()
    }

    private func autoStartProxyIfNeeded() {
        let isAutoStartArg = ProcessInfo.processInfo.arguments.contains("--autostart")
        let isFreshBootLogin = config.launchAtLogin && ProcessInfo.processInfo.systemUptime < 180
        guard (isAutoStartArg || isFreshBootLogin), caInstalled, !hasLeftoverBackup else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.0) { [weak self] in
            guard let self, self.phase == .idle else { return }
            self.loginRetries = self.config.proxyMode == .automatic ? 2 : 0
            self.appendLog("[自启动] 已随系统开机启动，正在自动开启汉化代理…")
            self.startProxy()
        }
    }

    func toggleLaunchAtLogin(_ enabled: Bool) {
        do {
            let result = try LaunchAtLoginManager.setEnabled(enabled)
            config.launchAtLogin = enabled
            saveConfig()
            switch result {
            case .enabled:
                appendLog("[自启动] 已开启开机自启动（macOS 登录项）。")
                showFeedback(.success, "已开启开机自启动")
            case .requiresApproval:
                appendLog("[自启动] 已注册登录项，需在「系统设置 → 通用 → 登录项」中允许 FigCN。")
                showFeedback(.info, "请在系统设置 → 登录项中允许 FigCN 自启动")
                LaunchAtLoginManager.openSystemLoginItemsSettings()
            case .enabledViaLaunchAgent:
                appendLog("[自启动] 已开启开机自启动（用户级 LaunchAgent）。")
                showFeedback(.success, "已开启开机自启动")
            case .disabled:
                appendLog("[自启动] 已关闭开机自启动。")
                showFeedback(.info, "已关闭开机自启动")
            }
        } catch {
            config.launchAtLogin = LaunchAtLoginManager.isEnabled
            appendLog("[自启动] 设置失败：\(error.localizedDescription)")
            showFeedback(.error, "开机自启动设置失败：\(error.localizedDescription)")
        }
    }

    private func loadCachedSpeedSummary() {
        let url = FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent(".figcn/cache/fast-ips.json")
        guard let data = try? Data(contentsOf: url),
              let cache = try? JSONDecoder().decode(FastIpCacheFile.self, from: data),
              !cache.domains.isEmpty else {
            return
        }
        lastSpeedtestLabel = Self.formatSpeedSummary(cache.domains, hasUpstream: cache.upstream != nil)
    }

    private static func formatSpeedSummary(_ domains: [String: DomainSpeedEntry], hasUpstream: Bool) -> String? {
        guard !domains.isEmpty else { return nil }
        if hasUpstream {
            let directCnt = domains.values.filter { ($0.route ?? "direct") == "direct" }.count
            let upCnt = domains.values.filter { $0.route == "upstream" }.count
            if let main = domains["www.figma.com"] {
                let tag = main.route == "upstream" ? "代理" : "直连"
                return "直连 \(directCnt) · 代理 \(upCnt)（主站\(tag) \(main.latency_ms)ms）"
            }
            return "直连 \(directCnt) · 代理 \(upCnt)（共 \(domains.count) 域名）"
        }
        if let main = domains["www.figma.com"] {
            return "www.figma.com \(main.latency_ms)ms · 共 \(domains.count) 域名"
        }
        if let first = domains.sorted(by: { $0.value.latency_ms < $1.value.latency_ms }).first {
            return "\(first.key) \(first.value.latency_ms)ms · 共 \(domains.count) 域名"
        }
        return nil
    }

    private func handleCoreLog(_ line: String) {
        if line.hasPrefix("[FigCN] CHECK ") {
            translation.record(line)
            if line == "[FigCN] CHECK offline" { scheduleNetworkCheck() }
        }
        if let result = upstreamFailures.observe(line, at: ProcessInfo.processInfo.systemUptime) {
            if result.suppressed > 0 { appendLog("[上游] 已合并 \(result.suppressed) 条重复连接错误") }
            if result.log { appendLog(line) }
            if result.check {
                if config.proxyMode == .automatic { scheduleNetworkCheck(after: 0) }
                else { recheckActiveUpstream() }
            }
            return
        }
        ProxyNotificationManager.shared.recordUpdates(line)
        switch certificateFailures.record(line) {
        case .log: appendLog(line)
        case .suppress: break
        case .warn:
            caInstalled = CertManager.isCATrusted
            certificateWarning = true
            appendLog("[证书] 客户端反复拒绝证书，请检查本地根证书并重启 Figma。相同错误每分钟汇总一次。")
        case .summary(let count):
            appendLog("[证书] 已合并 \(count) 条重复的证书拒绝错误。")
        }
    }

    func appendLog(_ line: String) {
        let trimmed = line.trimmingCharacters(in: .newlines)
        guard !trimmed.isEmpty else { return }
        logs.append(trimmed)
        if logs.count > 300 {
            logs.removeFirst(logs.count - 300)
        }
    }

    func copyLogs() {
        guard !logs.isEmpty else {
            showFeedback(.info, "暂无可复制的日志")
            return
        }
        let osVer = ProcessInfo.processInfo.operatingSystemVersionString
        let header = "FigCN v\(appVersion) | macOS \(osVer)"
        let payload = ([header] + logs).joined(separator: "\n")
        let pb = NSPasteboard.general
        pb.clearContents()
        pb.setString(payload, forType: .string)
        showFeedback(.success, "已复制 \(logs.count) 条日志到剪贴板")
    }

    func clearLogs() {
        logs.removeAll()
        showFeedback(.info, "已清空运行日志")
    }

    private func startPeriodicUpdateChecks() {
        DispatchQueue.main.asyncAfter(deadline: .now() + 3.0) { [weak self] in
            self?.checkForUpdates(manual: false)
        }
        updateCheckTimer?.invalidate()
        updateCheckTimer = Timer.scheduledTimer(withTimeInterval: Self.updateCheckInterval, repeats: true) { [weak self] _ in
            Task { @MainActor in
                self?.checkForUpdates(manual: false)
            }
        }
    }

    func checkForUpdates(manual: Bool = false) {
        guard !isCheckingUpdate, !isInstallingUpdate else { return }
        refreshPrompt()
        managePack("check")
        if manual { manualUpdateResult = nil }
        isCheckingUpdate = true
        let currentVer = appVersion
        if manual {
            appendLog("[更新] 正在检查新版本（当前 v\(currentVer)）…")
        }

        Task {
            do {
                let info = try await UpdateChecker.checkLatest(currentVersion: currentVer)
                self.manualUpdateResult = nil
                self.isCheckingUpdate = false
                if let info {
                    let ignored = UserDefaults.standard.string(forKey: Self.ignoredUpdateVersionKey)
                    if manual || ignored != info.version {
                        self.availableUpdate = info
                    }
                    self.appendLog("[更新] 发现新版本 v\(info.version)（当前 v\(currentVer)）")
                    if !manual && self.lastNotifiedUpdateVersion != info.version && ignored != info.version {
                        self.lastNotifiedUpdateVersion = info.version
                        ProxyNotificationManager.shared.sendUpdateAvailableNotification(
                            version: info.version,
                            notes: info.notes
                        )
                    }
                } else {
                    self.availableUpdate = nil
                    if manual {
                        self.appendLog("[更新] 当前已是最新版本（v\(currentVer)）。")
                        self.manualUpdateResult = .current
                    }
                }
            } catch {
                self.isCheckingUpdate = false
                if manual {
                    self.appendLog("[更新] 检查更新失败：\(error.localizedDescription)")
                    self.manualUpdateResult = .failed
                }
            }
        }
    }

    func openUpdateDownloadPage() {
        let url = availableUpdate?.downloadURL ?? URL(string: "https://figcn.rainforest.org.cn/")!
        NSWorkspace.shared.open(url)
    }

    func installAvailableUpdate() {
        guard !isCheckingUpdate, !isInstallingUpdate, let update = availableUpdate else { return }
        guard let pkgURL = update.packageURL else {
            openUpdateDownloadPage()
            return
        }

        isInstallingUpdate = true
        updateProgressText = "正在下载 v\(update.version)…"
        appendLog("[更新] 开始自动下载 v\(update.version)（\(pkgURL.absoluteString)）…")

        Task { [weak self] in
            guard let self else { return }
            do {
                let prepared = try await UpdateChecker.downloadAndPrepareUpdate(packageURL: pkgURL) { [weak self] status in
                    Task { @MainActor in
                        self?.updateProgressText = status
                    }
                }
                self.updateProgressText = "正在替换并重启…"
                self.appendLog("[更新] 下载与校验完成，正在停止代理并替换应用…")

                // 替换前先停止内核并恢复系统代理，避免残留进程或断网
                try self.shutdownProxy()

                try UpdateChecker.launchReplacementScript(
                    newAppURL: prepared.newAppURL,
                    tempDir: prepared.tempDir
                )
                NSApplication.shared.terminate(nil)
            } catch {
                self.shuttingDown = false
                self.isInstallingUpdate = false
                self.updateProgressText = nil
                self.appendLog("[更新] 自动更新失败：\(error.localizedDescription)")
                self.showFeedback(.error, "自动更新失败：\(error.localizedDescription)，可点击“手动下载”")
            }
        }
    }

    func dismissAvailableUpdate() {
        if let ver = availableUpdate?.version {
            UserDefaults.standard.set(ver, forKey: Self.ignoredUpdateVersionKey)
        }
        availableUpdate = nil
    }

    func showFeedback(_ tone: FeedbackTone, _ message: String, autoDismissAfter seconds: TimeInterval? = nil) {
        feedbackDismissWorkItem?.cancel()
        actionFeedback = ActionFeedback(tone: tone, message: message)
        let duration = seconds ?? (tone == .error ? 6.0 : 4.0)
        let item = DispatchWorkItem { [weak self] in
            Task { @MainActor in
                self?.actionFeedback = nil
            }
        }
        feedbackDismissWorkItem = item
        DispatchQueue.main.asyncAfter(deadline: .now() + duration, execute: item)
    }

    func dismissFeedback() {
        feedbackDismissWorkItem?.cancel()
        feedbackDismissWorkItem = nil
        actionFeedback = nil
    }

    func loadConfig() {
        guard let data = try? Data(contentsOf: configFileURL),
              let decoded = try? JSONDecoder().decode(AppConfig.self, from: data) else {
            return
        }
        config = decoded
        if config.mcpPort != 18456 {
            config.mcpPort = 18456
            statusBanner = "Bridge 使用固定端口 18456，请同步更新 AI 客户端地址。"
            appendLog("[MCP] " + (statusBanner ?? ""))
        }
    }

    func saveConfig() {
        configSaveWorkItem?.cancel()
        let snapshot = config
        let url = configFileURL
        let item = DispatchWorkItem {
            let dir = url.deletingLastPathComponent()
            try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            if let data = try? JSONEncoder().encode(snapshot) {
                try? data.write(to: url, options: .atomic)
            }
        }
        configSaveWorkItem = item
        DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + 0.2, execute: item)
    }

    private func checkLeftoverBackupOnLaunch() {
        if SystemProxyManager.hasBackupFile {
            hasLeftoverBackup = true
            statusBanner = "检测到未完成的代理恢复，请在设置中核对并恢复系统代理。"
            appendLog("[恢复提示] 检测到未恢复的系统代理备份。")
        }
    }

    private func startProxyWatcher() {
        proxyWatcher.start { [weak self] changed in
            Task { @MainActor in
                guard let self else { return }
                if changed { self.scheduleNetworkCheck() }
                if self.phase == .idle { self.previewRoute() }
                else { self.evaluateProxyOwnership() }
            }
        }
        wakeObserver = NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.didWakeNotification, object: nil, queue: .main
        ) { [weak self] _ in
            Task { @MainActor in
                self?.evaluateProxyOwnership()
                self?.scheduleNetworkCheck()
            }
        }
    }

    private func startFigmaActivationWatcher() {
        workspaceObserver = NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.didActivateApplicationNotification,
            object: nil,
            queue: .main
        ) { [weak self] notification in
            guard let app = notification.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication else {
                return
            }
            let bundleId = app.bundleIdentifier?.lowercased() ?? ""
            let appName = app.localizedName?.lowercased() ?? ""
            guard bundleId.contains("figma") || appName == "figma" else { return }
            Task { @MainActor in
                self?.handleFigmaActivated()
            }
        }
    }

    private func handleFigmaActivated() {
        guard phase == .running, proxyHijacked, !hijackMutedForCurrentSession else { return }
        // 再次确认代理确实仍未指向 FigCN
        let snap = SystemProxyManager.getCurrentProxy()
        if snap.isPointingTo(host: config.listenHost, port: config.port) {
            clearHijackState(logRecovery: true)
            return
        }
        let now = Date()
        if let last = lastHijackNotificationDate,
           now.timeIntervalSince(last) < Self.figmaReminderCooldown {
            return
        }
        lastHijackNotificationDate = now
        ProxyNotificationManager.shared.sendProxyHijackedNotification(isReminder: true)
    }

    private func evaluateProxyOwnership() {
        guard !reclaiming else { return }
        guard phase == .running else {
            clearHijackState(logRecovery: false)
            return
        }
        let snap = SystemProxyManager.getCurrentProxy()
        let stillOurs = snap.isPointingTo(host: config.listenHost, port: config.port)
        if stillOurs {
            hijackDebounceWorkItem?.cancel()
            hijackDebounceWorkItem = nil
            if proxyHijacked {
                translation = TranslationCheck()
                clearHijackState(logRecovery: true)
            }
            return
        }

        // 已经处于被接管状态时，不重复触发通知
        if proxyHijacked {
            return
        }

        // 防抖：等待 3 秒再次确认，避免其他代理工具连续改写时误报或连弹
        hijackDebounceWorkItem?.cancel()
        let workItem = DispatchWorkItem { [weak self] in
            Task { @MainActor in
                self?.confirmProxyHijacked()
            }
        }
        hijackDebounceWorkItem = workItem
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.hijackDebounceInterval, execute: workItem)
    }

    private func confirmProxyHijacked() {
        hijackDebounceWorkItem = nil
        guard phase == .running, !proxyHijacked, !reclaiming else { return }
        let snap = SystemProxyManager.getCurrentProxy()
        guard !snap.isPointingTo(host: config.listenHost, port: config.port) else { return }

        if config.proxyMode == .automatic && !guardPaused {
            if conflicts.allowRecovery(at: ProcessInfo.processInfo.systemUptime) {
                reclaimSystemProxy(automatic: true)
                return
            }
            pauseGuard("一分钟内系统代理已变化三次，已暂停自动接管")
        }
        reportConflict()
    }

    private func confirmRecovery() {
        let id = serviceID
        // Give SystemConfiguration time to publish the helper's write.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [weak self] in
            guard let self, self.serviceID == id, self.phase == .running,
                  !self.proxyHijacked, !self.shuttingDown,
                  SystemProxyManager.getCurrentProxy().isPointingTo(host: self.config.listenHost, port: self.config.port),
                  self.conflicts.confirmedRecovery(at: ProcessInfo.processInfo.systemUptime) else { return }
            self.showProxyReminder = true
            self.appendLog("[网络] 已自动恢复两次，请保持 FigCN 为系统代理。")
            ProxyNotificationManager.shared.sendKeepProxyReminder()
        }
    }

    private func reportConflict() {
        showProxyReminder = false
        proxyHijacked = true
        appendLog("[警告] 系统代理已被其他工具（如 Clash/Surge）改写，FigCN 汉化可能暂时失效。")

        guard !hijackMutedForCurrentSession else { return }
        let now = Date()
        if let last = lastHijackNotificationDate,
           now.timeIntervalSince(last) < Self.hijackNotifyCooldown {
            return
        }
        lastHijackNotificationDate = now
        ProxyNotificationManager.shared.sendProxyHijackedNotification(isReminder: false)
    }

    private func clearHijackState(logRecovery: Bool) {
        hijackDebounceWorkItem?.cancel()
        hijackDebounceWorkItem = nil
        let wasHijacked = proxyHijacked
        proxyHijacked = false
        conflictReason = nil
        hijackMutedForCurrentSession = false
        ProxyNotificationManager.shared.clearProxyHijackedNotification()
        if logRecovery && wasHijacked {
            appendLog("[系统代理] 已重新指向 FigCN (\(config.listenHost):\(config.port))。")
        }
    }

    func ignoreCurrentHijack() {
        guard proxyHijacked else { return }
        hijackMutedForCurrentSession = true
        guardPaused = true
        ProxyNotificationManager.shared.clearProxyHijackedNotification()
        conflictReason = "已保留当前网络，点击「恢复汉化」可重试"
        showFeedback(.info, "已停止自动接管和本次提醒")
        appendLog("[系统代理] 已保留当前网络。")
    }

    func selectProxyMode(_ mode: ProxyMode) {
        guard phase != .running, !phase.isBusy, !isDetectingUpstream else { return }
        resetNetworkChecks()
        networkRoute = nil
        config.proxyMode = mode
        config.proxyGuardEnabled = mode == .automatic
        config.upstreamEnabled = mode == .manual
        previewSnapshot = nil
        upstreamHint = nil
        saveConfig()
        previewRoute()
    }

    var effectiveUpstream: String {
        switch config.proxyMode {
        case .direct: return ""
        case .manual: return config.upstream.trimmingCharacters(in: .whitespacesAndNewlines)
        case .automatic: return detectedUpstream
        }
    }

    private func previewRoute() {
        guard config.proxyMode == .automatic, !isRestoringProxy, !isDetectingUpstream,
              !phase.isBusy, phase != .running, !shuttingDown else { return }
        let snapshot = SystemProxyManager.getCurrentProxy()
        guard snapshot != previewSnapshot else { return }
        previewSnapshot = snapshot
        checkAutomatic(snapshot, start: false)
    }

    private func verifyRoute(_ route: String, port: Int) async throws -> NetworkRoute {
        let option = route.isEmpty ? (config.fastDirectEnabled ? ["--fast-direct"] : []) : ["--upstream", route]
        let args = ["check-route", "--details", "--self-port", String(port)] + option
        if let result = try? await Task.detached(operation: {
            try NetworkRoute.decode(CoreProcessManager.runOneShot(args))
        }).value {
            return result
        } else {
            throw NSError(domain: "FigCN", code: 6, userInfo: [NSLocalizedDescriptionKey:
                route.isEmpty ? "暂时连不上 Figma，请检查网络或 VPN" : "本机代理无法连接 Figma，请检查代理后重试"])
        }
    }

    private func verifyManualRoute() async throws {
        let args = ["detect-upstream", "--self-host", config.listenHost, "--self-port",
                    String(config.port), "--verify", effectiveUpstream]
        let verified = try? await Task.detached {
            let raw = try CoreProcessManager.runOneShot(args)
            return try JSONDecoder().decode(DetectResult.self, from: Data(raw.utf8))
        }.value
        guard let verified, !verified.upstream.isEmpty else {
            throw NSError(domain: "FigCN", code: 8, userInfo: [NSLocalizedDescriptionKey: "手动上游不可用，请检查端口"])
        }
    }

    private func resetNetworkChecks() {
        loginTask?.cancel()
        networkTask?.cancel()
        networkEpoch += 1
        checkingNetwork = false
        networkUnavailable = false
        retryDelay = 5
        loginRetries = 0
    }

    // Network-only changes do not consume the proxy conflict budget. A newer
    // path, an external owner, stop or quit invalidates any outstanding check.
    func scheduleNetworkCheck(after seconds: Int = 2) {
        guard config.proxyMode == .automatic, !shuttingDown else { return }
        networkTask?.cancel()
        networkEpoch += 1
        checkingNetwork = false
        networkTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(seconds) * 1_000_000_000)
            guard let self, !Task.isCancelled, !self.shuttingDown else { return }
            if self.phase.isBusy || self.isDetectingUpstream || self.reclaiming || self.isRestoringProxy {
                self.scheduleNetworkCheck()
            } else if self.phase == .running {
                self.recheckActiveUpstream()
            } else {
                self.previewSnapshot = nil
                self.previewRoute()
            }
        }
    }

    private func recheckActiveUpstream() {
        guard phase == .running, !proxyHijacked, !reclaiming, !checkingNetwork else { return }
        let id = serviceID, epoch = networkEpoch
        let snapshot = SystemProxyManager.getCurrentProxy()
        guard snapshot.isPointingTo(host: config.listenHost, port: config.port) else { return }
        checkingNetwork = true
        Task {
            defer { if epoch == networkEpoch { checkingNetwork = false } }
            let result: NetworkRoute?
            do {
                if config.proxyMode == .manual {
                    try await verifyManualRoute()
                    result = nil
                } else {
                    result = try await verifyRoute(effectiveUpstream, port: config.port)
                }
            } catch {
                guard id == serviceID, epoch == networkEpoch, !reclaiming,
                      snapshot == SystemProxyManager.getCurrentProxy() else { return }
                if config.proxyMode != .automatic { upstreamFailed(error.localizedDescription); return }
                if !networkUnavailable { appendLog("[网络] 暂时无法连接 Figma，等待网络恢复") }
                networkUnavailable = true
                networkRoute = nil
                scheduleNetworkCheck(after: retryDelay)
                retryDelay = min(60, retryDelay * 3)
                return
            }
            guard id == serviceID, epoch == networkEpoch, !reclaiming,
                  snapshot == SystemProxyManager.getCurrentProxy() else { return }
            if networkUnavailable { appendLog("[网络] 已恢复 Figma 连接") }
            networkRoute = result
            networkUnavailable = false
            retryDelay = 5
            translation.record("[FigCN] CHECK online")
            upstreamHint = nil
        }
    }

    private func scheduleLoginRetry(after seconds: Int) {
        loginTask?.cancel()
        loginTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(seconds) * 1_000_000_000)
            guard let self, !Task.isCancelled, !self.shuttingDown, self.phase == .idle else { return }
            self.startProxy()
        }
    }

    private func checkAutomatic(_ snapshot: SystemProxySnapshot, start: Bool) {
        isDetectingUpstream = true
        upstreamHint = "正在检查 Figma 连接…"
        let port = config.port
        Task {
            defer {
                isDetectingUpstream = false
                if startPending && !shuttingDown {
                    startPending = false
                    startProxy()
                } else if !start && snapshot != SystemProxyManager.getCurrentProxy() { previewRoute() }
            }
            do {
                let route = try snapshot.route(port: port)
                let verified = try await verifyRoute(route, port: port)
                guard !shuttingDown, phase != .running, config.proxyMode == .automatic else { return }
                guard snapshot == SystemProxyManager.getCurrentProxy() else {
                    if start && loginRetries > 0 {
                        loginRetries -= 1
                        scheduleLoginRetry(after: 3)
                    } else if start { upstreamFailed("网络刚刚切换，请重试") }
                    return
                }
                networkRoute = verified
                detectedUpstream = route
                previewSnapshot = snapshot
                upstreamHint = nil
                appendLog("[网络] " + upstreamSubtitle)
                if start {
                    loginRetries = 0
                    startVerifiedProxy(expected: snapshot)
                }
            } catch {
                guard !shuttingDown else { return }
                networkRoute = nil
                detectedUpstream = ""
                if start && loginRetries > 0 && (error as NSError).code == 6 {
                    loginRetries -= 1
                    upstreamHint = "正在等待网络就绪，将自动重试"
                    scheduleLoginRetry(after: loginRetries == 1 ? 5 : 15)
                } else if start {
                    loginRetries = 0
                    upstreamFailed(error.localizedDescription)
                } else {
                    upstreamHint = error.localizedDescription
                }
            }
        }
    }

    func editUpstream(_ value: String) {
        config.upstream = value
        config.upstreamAutomatic = false
        upstreamHint = nil
        saveConfig()
    }

    var upstreamSubtitle: String {
        if reclaiming { return "正在验证新网络，请稍候…" }
        if proxyHijacked { return conflictReason ?? "请恢复汉化，或保持当前网络" }
        if let hint = upstreamHint { return hint }
        if config.proxyMode == .automatic && translation.stage == .offline && !networkUnavailable { return "正在确认 Figma 连接…" }
        if config.proxyMode == .direct { return "强制直连 · 不自动接管" }
        if config.proxyMode == .automatic {
            if checkingNetwork { return "正在确认 Figma 连接…" }
            if networkUnavailable { return "正在等待网络恢复，将自动重试" }
            return networkRoute?.label(proxy: !detectedUpstream.isEmpty) ?? "自动跟随系统网络"
        }
        return upstreamLabel(client: nil)
    }

    var networkDetails: String {
        if config.proxyMode == .automatic && !detectedUpstream.isEmpty && networkRoute != nil &&
            !proxyHijacked && upstreamHint == nil && !checkingNetwork {
            return upstreamSubtitle + " · " + upstreamLabel(client: "上游")
        }
        return upstreamSubtitle
    }

    private func upstreamLabel(client: String?) -> String {
        guard let url = URL(string: effectiveUpstream), let host = url.host else { return "请在设置中填写代理地址" }
        let name = client ?? (config.proxyMode == .automatic ? (phase == .running ? "已自动串联" : "已检测到代理") : "手动指定")
        let scheme = url.scheme?.lowercased() ?? "http"
        let port = url.port ?? (scheme.hasPrefix("socks") ? 1080 : (scheme == "https" ? 443 : 80))
        let prefix = scheme == "http" ? "" : scheme.uppercased() + " · "
        return "\(name) · \(prefix)\(host):\(port)"
    }

    func detectUpstream(replace: Bool = false, startAfter: Bool = false) {
        guard config.proxyMode == .manual, !isDetectingUpstream, !phase.isBusy, phase != .running else { return }
        isDetectingUpstream = true
        statusBanner = nil
        let saved = config.upstream.trimmingCharacters(in: .whitespacesAndNewlines)
        let manual = !replace
        guard !manual || !saved.isEmpty else {
            isDetectingUpstream = false
            upstreamFailed("请在设置中填写代理地址或点击「重新侦测」")
            return
        }
        let snapshot = SystemProxyManager.getCurrentProxy()
        let option = manual ? ["--verify", saved] : []
        let args = ["detect-upstream", "--self-host", config.listenHost, "--self-port", String(config.port)] + option
        upstreamHint = manual ? "正在验证手填代理…" : "正在侦测本地代理…"
        Task {
            defer {
                isDetectingUpstream = false
                if startPending && !shuttingDown { startPending = false; startProxy() }
            }
            do {
                let res = try await Task.detached {
                    let raw = try CoreProcessManager.runOneShot(args)
                    return try JSONDecoder().decode(DetectResult.self, from: Data(raw.utf8))
                }.value
                guard config.proxyMode == .manual, !shuttingDown else { return }
                guard !res.upstream.isEmpty else {
                    upstreamFailed(res.error ?? "未发现可用代理，请检查代理工具或手动填写")
                    return
                }
                if !manual {
                    config.upstream = res.upstream
                    config.upstreamAutomatic = false
                    saveConfig()
                }
                let label = upstreamLabel(client: res.client_name)
                upstreamHint = label
                appendLog("[上游] 已验证 " + label)
                if startAfter {
                    startVerifiedProxy(expected: snapshot)
                } else {
                    showFeedback(.success, "已验证 " + label)
                }
            } catch {
                upstreamFailed("侦测失败，请检查内核后重试")
            }
        }
    }

    private func upstreamFailed(_ message: String) {
        upstreamHint = message
        appendLog("[上游] " + message)
        showFeedback(.error, message)
    }

    private static var figmaApps: [NSRunningApplication] {
        NSRunningApplication.runningApplications(withBundleIdentifier: "com.figma.Desktop")
    }

    func inspectStartup() {
        guard phase != .running, !phase.isBusy, !repairing else { return }
        previewRoute()
        figmaWasOpen = !Self.figmaApps.isEmpty
        hasFigmaCache = FigmaCacheManager.hasCache()
        caInstalled = CertManager.isCATrusted
    }

    func startProxy() {
        guard !repairing, !isRestoringProxy, !phase.isBusy, phase != .running, !shuttingDown else { return }
        if isDetectingUpstream { startPending = true; return }
        loginTask?.cancel()
        figmaWasOpen = !Self.figmaApps.isEmpty
        hasFigmaCache = FigmaCacheManager.hasCache()
        caInstalled = CertManager.isCATrusted
        guard caInstalled, !isInstallingCA else {
            showFeedback(.info, "请先安装并信任本地证书")
            return
        }
        guard !hasLeftoverBackup else {
            showFeedback(.info, "请先恢复上次的系统代理设置")
            return
        }
        appendLog("[自检] Figma \(figmaWasOpen ? "已打开" : "未打开") · \(hasFigmaCache ? "发现桌面缓存" : "未发现桌面缓存")")
        conflicts = ProxyConflictWindow()
        guardPaused = false
        switch config.proxyMode {
        case .automatic: checkAutomatic(SystemProxyManager.getCurrentProxy(), start: true)
        case .manual: detectUpstream(startAfter: true)
        case .direct: startVerifiedProxy(expected: SystemProxyManager.getCurrentProxy())
        }
    }

    private func startVerifiedProxy(expected: SystemProxySnapshot, switching: Bool = false) {
        guard !isRestoringProxy, !phase.isBusy, phase != .running, !shuttingDown else { return }
        statusBanner = nil

        let host = config.listenHost.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            ? "127.0.0.1"
            : config.listenHost.trimmingCharacters(in: .whitespacesAndNewlines)
        let port = config.port

        let upstream = effectiveUpstream

        // 防回环校验
        if !upstream.isEmpty, let url = URL(string: upstream), let uHost = url.host {
            let defaultPort = url.scheme == "https" ? 443 : (url.scheme?.hasPrefix("socks") == true ? 1080 : 80)
            let uPort = url.port ?? defaultPort
            if LoopbackHelper.isSameEndpoint(uHost, uPort, host, port) {
                phase = .error("上游代理与监听端口冲突")
                statusBanner = "上游代理不能指向当前监听地址 \(host):\(port)。"
                appendLog("[错误] 拒绝启动：上游代理与监听端口冲突。")
                return
            }
        }

        saveConfig()
        let id = UUID()
        serviceID = id
        translation = TranslationCheck()
        phase = .starting
        certificateFailures = CertificateFailureMonitor()
        certificateWarning = false
        appendLog("[启动] 正在启动 figcn-core (\(host):\(port))…")

        do {
            try coreManager.start(
                host: host,
                port: port,
                upstream: upstream.isEmpty ? nil : upstream,
                fastDirect: config.fastDirectEnabled,
                enhancePluginSearch: config.enhancePluginSearch,
                enhanceFontPicker: config.enhanceFontPicker,
                enhanceUi3Toolbar: config.enhanceUi3Toolbar,
                enhancePluginSidebar: config.enhancePluginSidebar,
                mcpEnabled: config.mcpEnabled,
                mcpPort: config.mcpPort,
                onLog: { [weak self] line in
                    Task { @MainActor in
                        guard let self, self.serviceID == id else { return }
                        self.handleCoreLog(line)
                    }
                },
                onReady: { [weak self] actualPort in
                    Task { @MainActor in
                        guard let self, self.serviceID == id, self.phase == .starting else { return }
                        if actualPort != port {
                            self.config.port = actualPort
                            self.saveConfig()
                            self.showFeedback(.info, "端口 \(port) 不可用，已切换到 \(actualPort)")
                        }
                        self.caInstalled = CertManager.isCATrusted
                        self.applySystemProxyAfterReady(host: host, port: actualPort, expected: expected, switching: switching)
                        self.startMcpHealthPollingIfNeeded()
                    }
                },
                onExit: { [weak self] code in
                    Task { @MainActor in
                        guard let self, self.serviceID == id else { return }
                        self.appendLog("[内核] 已退出，状态码: \(code)")
                        self.finishProxy(code == 0 ? .idle : .error("内核退出(\(code))"))
                    }
                }
            )
        } catch {
            if switching { finishProxy(.error("切换失败，已保留当前网络")) }
            else { phase = .error(error.localizedDescription) }
            statusBanner = error.localizedDescription
            appendLog("[启动失败] \(error.localizedDescription)")
        }
    }

    private func checkAlreadyOpen(id: UUID) {
        guard figmaWasOpen else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + 30) { [weak self] in
            guard let self, self.serviceID == id, self.figmaWasOpen,
                  self.translation.stage == .waiting, !Self.figmaApps.isEmpty else { return }
            self.translation.record("[FigCN] CHECK unknown")
        }
    }

    private func applySystemProxyAfterReady(host: String, port: Int, expected: SystemProxySnapshot, switching: Bool) {
        appendLog("[系统代理] 内核已就绪，正在设置系统代理为 \(host):\(port)…")
        let id = serviceID
        SystemProxyManager.reclaimQueue.async {
            let result = Result { try SystemProxyManager.setSystemProxy(host: host, port: port, expected: expected) }
            DispatchQueue.main.async {
                guard self.serviceID == id, self.phase == .starting else { return }
                switch result {
                case .success:
                    self.phase = .running
                    self.checkAlreadyOpen(id: id)
                    if switching { self.showFeedback(.success, "已适配新网络，请刷新设计文件") }
                    self.hasLeftoverBackup = false
                    self.clearHijackState(logRecovery: false)
                    self.appendLog("[系统代理] 设置完成，FigCN 已开始工作。")
                    self.evaluateProxyOwnership()
                    if switching { self.confirmRecovery() }
                case .failure(let error):
                    self.statusBanner = "系统代理设置失败：\(error.localizedDescription)"
                    self.appendLog("[系统代理] 设置失败：\(error.localizedDescription)")
                    self.finishProxy(.error("代理设置失败"))
                }
            }
        }
    }

    private func pauseGuard(_ reason: String) {
        guardPaused = true
        conflictReason = reason
        appendLog("[智能代理] " + reason + "，已暂停自动接管。")
        showFeedback(.error, reason)
    }

    func reclaimSystemProxy(automatic: Bool = false) {
        guard phase == .running, !reclaiming, !shuttingDown else { return }
        let expected = SystemProxyManager.getCurrentProxy()
        let host = config.listenHost, port = config.port
        if expected.isPointingTo(host: host, port: port) {
            clearHijackState(logRecovery: true)
            return
        }
        let id = serviceID
        resetNetworkChecks()
        reclaiming = true
        translation = TranslationCheck()
        Task {
            defer { if serviceID == id { reclaiming = false } }
            do {
                if config.proxyMode == .automatic {
                    let route = try expected.route(port: port)
                    let verified = try await verifyRoute(route, port: port)
                    guard serviceID == id, phase == .running else { return }
                    guard expected == SystemProxyManager.getCurrentProxy() else {
                        reclaiming = false
                        evaluateProxyOwnership()
                        return
                    }
                    networkRoute = verified
                    if !automatic { conflicts = ProxyConflictWindow(); guardPaused = false }
                    if route != detectedUpstream {
                        detectedUpstream = route
                        upstreamHint = nil
                        appendLog("[智能代理] 线路已变化，正在切换内核")
                        stopCore()
                        phase = .idle
                        startVerifiedProxy(expected: expected, switching: true)
                        return
                    }
                } else if config.proxyMode == .manual {
                    try await verifyManualRoute()
                }
                guard serviceID == id, phase == .running else { return }
                try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
                    SystemProxyManager.reclaimQueue.async {
                        continuation.resume(with: Result {
                            try SystemProxyManager.setSystemProxy(host: host, port: port, expected: expected)
                        })
                    }
                }
                guard serviceID == id, phase == .running else { return }
                guard SystemProxyManager.getCurrentProxy().isPointingTo(host: host, port: port) else {
                    throw NSError(domain: "FigCN", code: 7, userInfo: [NSLocalizedDescriptionKey: "代理再次被改写"])
                }
                upstreamHint = nil
                clearHijackState(logRecovery: true)
                if automatic { confirmRecovery() }
                showFeedback(.success, "已恢复汉化代理，请刷新设计文件")
            } catch {
                guard serviceID == id, phase == .running else { return }
                if expected != SystemProxyManager.getCurrentProxy() {
                    reclaiming = false
                    evaluateProxyOwnership()
                    return
                }
                pauseGuard(error.localizedDescription)
                reportConflict()
            }
        }
    }

    func stopProxy() {
        finishProxy(.idle)
    }

    private func stopCore() {
        showProxyReminder = false
        resetNetworkChecks()
        serviceID = UUID()
        reclaiming = false
        guardPaused = false
        previewSnapshot = nil
        upstreamFailures = UpstreamFailures()
        translation = TranslationCheck()
        phase = .stopping
        certificateWarning = false
        stopMcpHealthPolling()
        coreManager.stop()
        clearHijackState(logRecovery: false)
    }

    private func finishProxy(_ finalPhase: ProxyPhase) {
        guard phase == .running || phase == .starting else { return }
        stopCore()
        SystemProxyManager.reclaimQueue.async {
            let result = Result { try SystemProxyManager.releaseIfOwned() }
            DispatchQueue.main.async {
                self.phase = finalPhase
                self.inspectStartup()
                self.hasLeftoverBackup = SystemProxyManager.hasBackupFile
                if case .failure(let error) = result {
                    self.statusBanner = "代理已停止，恢复失败，请在设置中重试：\(error.localizedDescription)"
                    self.appendLog("[系统代理] 恢复失败：\(error.localizedDescription)")
                } else {
                    self.appendLog("[停止] 代理已停止，已保留其他工具的当前设置。")
                }
            }
        }
    }

    func shutdownProxy() throws {
        shuttingDown = true
        resetNetworkChecks()
        startPending = false
        if phase == .running || phase == .starting { stopCore() }
        guard phase == .stopping || isRestoringProxy else { return }
        defer { phase = .idle }
        try SystemProxyManager.reclaimQueue.sync { try SystemProxyManager.releaseIfOwned() }
    }

    func restoreSystemProxyManually() {
        guard !isRestoringProxy, !isDetectingUpstream, !phase.isBusy, phase != .running else { return }
        guard SystemProxyManager.hasBackupFile else {
            appendLog("[系统代理] 当前没有可恢复的系统代理备份。")
            showFeedback(.info, "当前没有可恢复的系统代理备份")
            return
        }
        isRestoringProxy = true
        Task.detached {
            do {
                try SystemProxyManager.restoreSystemProxy()
                await MainActor.run {
                    self.isRestoringProxy = false
                    self.hasLeftoverBackup = false
                    self.clearHijackState(logRecovery: false)
                    self.statusBanner = nil
                    self.previewSnapshot = nil
                    self.previewRoute()
                    self.appendLog("[系统代理] 已手动恢复备份的系统代理。")
                    self.showFeedback(.success, "已恢复此前备份的系统代理")
                }
            } catch {
                await MainActor.run {
                    self.isRestoringProxy = false
                    self.statusBanner = nil
                    self.appendLog("[系统代理] 恢复失败：\(error.localizedDescription)")
                    self.showFeedback(.error, "恢复系统代理失败：\(error.localizedDescription)")
                }
            }
        }
    }

    func installCA() {
        guard !isInstallingCA else { return }
        isInstallingCA = true
        appendLog("[证书] 正在准备并安装 FigCN 根证书…")
        Task.detached {
            do {
                let certPath = try CoreProcessManager.runOneShot(["init-ca"])
                let msg = try CertManager.installCA(certPath: certPath)
                guard CertManager.isCATrusted else {
                    throw NSError(domain: "FigCN.Cert", code: 1, userInfo: [
                        NSLocalizedDescriptionKey: "当前根证书未通过系统验证，请检查钥匙串中的信任设置。"
                    ])
                }
                await MainActor.run {
                    self.isInstallingCA = false
                    self.caInstalled = true
                    self.certificateWarning = false
                    self.certificateFailures = CertificateFailureMonitor()
                    self.statusBanner = nil
                    self.appendLog("[证书] \(msg)")
                    self.showFeedback(.success, "根证书已验证，请彻底退出并重新打开 Figma")
                }
            } catch {
                let trusted = CertManager.isCATrusted
                await MainActor.run {
                    self.caInstalled = trusted
                    self.isInstallingCA = false
                    self.statusBanner = nil
                    self.appendLog("[证书] 安装失败：\(error.localizedDescription)")
                    self.showFeedback(.error, "证书安装失败：\(error.localizedDescription)")
                }
            }
        }
    }

    func repairFigma(reopen: Bool) {
        guard !repairing, !phase.isBusy, !isDetectingUpstream else { return }
        let id = serviceID
        let apps = Self.figmaApps
        let url = apps.first?.bundleURL ?? NSWorkspace.shared.urlForApplication(withBundleIdentifier: "com.figma.Desktop")
        guard !reopen || url != nil else {
            showFeedback(.info, "未找到 Figma 桌面端。使用网页版请刷新设计文件。")
            return
        }
        hasFigmaCache = FigmaCacheManager.hasCache()
        let alert = NSAlert()
        alert.messageText = reopen ? "重新打开 Figma？" : "清理 Figma 桌面缓存？"
        alert.informativeText = "请先保存并同步工作。" + (apps.isEmpty ? "" : "将请求 Figma 退出，未退出时不会清理。") +
            (reopen ? (hasFigmaCache ? "建议先重启，仍为英文再清理缓存。网页版请刷新。" : "没有检测到桌面缓存。网页版请刷新。") : "清理后需手动重新打开 Figma。")
        alert.addButton(withTitle: "取消")
        alert.addButton(withTitle: reopen ? (apps.isEmpty ? "打开 Figma" : "仅重启") : "清理缓存")
        if reopen && hasFigmaCache { alert.addButton(withTitle: "清理并打开") }
        let choice = alert.runModal()
        guard choice == .alertSecondButtonReturn || choice == .alertThirdButtonReturn,
              id == serviceID, !repairing else { return }
        let clear = !reopen || choice == .alertThirdButtonReturn
        repairing = true
        Task {
            defer { repairing = false }
            for app in apps { app.terminate() }
            for _ in 0..<48 {
                if Self.figmaApps.isEmpty { break }
                try? await Task.sleep(nanoseconds: 250_000_000)
            }
            guard id == serviceID else { return }
            guard Self.figmaApps.isEmpty else {
                showFeedback(.error, "Figma 仍在运行，未清理。请按 ⌘Q 退出后重试。")
                return
            }
            if clear {
                let result = await Task.detached { FigmaCacheManager.clearCache() }.value
                guard id == serviceID else { return }
                hasFigmaCache = FigmaCacheManager.hasCache()
                appendLog("[缓存] 已清理 \(result.clearedCount) 个目录，失败 \(result.failedMessages.count) 个。")
                guard result.failedMessages.isEmpty else {
                    showFeedback(.error, "部分缓存清理失败，请检查文件权限后重试。")
                    return
                }
                showFeedback(.info, result.clearedCount > 0 ? "已清理桌面缓存，请重新打开设计文件" : "未发现需要清理的缓存")
            }
            figmaWasOpen = false
            translation.record("[FigCN] CHECK editor")
            if reopen, let url {
                do {
                    _ = try await NSWorkspace.shared.openApplication(at: url, configuration: .init())
                } catch {
                    showFeedback(.error, "无法启动 Figma，请手动打开设计文件。")
                }
            }
        }
    }

    func runSpeedtest() {
        guard !isTestingSpeed else { return }
        isTestingSpeed = true
        let upstream = effectiveUpstream
        if upstream.isEmpty {
            appendLog("[智能加速] 正在测速优选 Figma 直连节点 IP…")
        } else {
            appendLog("[智能加速] 正在对比直连与上游代理速度…")
        }

        Task.detached {
            do {
                var args = ["speedtest", "--json"]
                if !upstream.isEmpty {
                    args += ["--upstream", upstream]
                }
                let raw = try CoreProcessManager.runOneShot(args)
                guard let data = raw.data(using: .utf8) else { return }
                let summary = try JSONDecoder().decode(SpeedtestSummary.self, from: data)
                await MainActor.run {
                    self.isTestingSpeed = false
                    for (domain, entry) in summary.domains.sorted(by: { $0.key < $1.key }) {
                        if let upMs = entry.upstream_latency_ms {
                            let tag = entry.route == "upstream" ? "选代理" : "选直连"
                            let dStr = entry.direct_latency_ms.map { "\($0)ms" } ?? "不可达"
                            let ipPart = entry.best_ip.isEmpty ? "" : " · \(entry.best_ip)"
                            self.appendLog("[智能加速] \(domain) -> \(tag)（直连 \(dStr) vs 代理 \(upMs)ms\(ipPart)）")
                        } else {
                            self.appendLog("[智能加速] \(domain) -> \(entry.best_ip) (\(entry.latency_ms)ms)")
                        }
                    }
                    if summary.optimized_count > 0 {
                        let hasUp = summary.upstream != nil
                        self.lastSpeedtestLabel = Self.formatSpeedSummary(summary.domains, hasUpstream: hasUp)
                        let tip = self.phase == .running ? "（已热生效）" : ""
                        if hasUp {
                            self.showFeedback(
                                .success,
                                "双路择优完成：\(summary.direct_count) 域名直连 · \(summary.upstream_count) 域名走代理\(tip)"
                            )
                        } else {
                            let mainMs = summary.domains["www.figma.com"].map { "www.figma.com \($0.latency_ms)ms，" } ?? ""
                            self.showFeedback(
                                .success,
                                "测速完成：\(mainMs)已优选 \(summary.optimized_count)/\(summary.total_domains) 个域名\(tip)"
                            )
                        }
                    } else {
                        self.showFeedback(.error, "未测出可用节点，请检查网络或上游代理配置")
                    }
                }
            } catch {
                await MainActor.run {
                    self.isTestingSpeed = false
                    self.appendLog("[智能加速] 测速失败：\(error.localizedDescription)")
                    self.showFeedback(.error, "测速失败：\(error.localizedDescription)")
                }
            }
        }
    }

    func updateLanguageCache() {
        guard !isUpdatingLanguageCache else { return }
        isUpdatingLanguageCache = true
        let upstream = effectiveUpstream
        appendLog("[更新] 正在检查语言包、字体词典、插件词典、注入字典和增强规则…")
        Task.detached {
            do {
                var args = ["update-cache"]
                if !upstream.isEmpty {
                    args += ["--upstream", upstream]
                }
                let out = try CoreProcessManager.runOneShot(args)
                await MainActor.run {
                    self.isUpdatingLanguageCache = false
                    ProxyNotificationManager.shared.recordUpdates(out)
                    for line in out.split(separator: "\n") {
                        self.appendLog(String(line))
                    }
                    self.appendLog("[更新] 本地缓存更新完成。")
                    if self.phase == .running { self.translation.record("[FigCN] CHECK ready") }
                    self.showFeedback(.success, "语言包、字体、插件词典、注入字典和增强规则检查完成")
                }
            } catch {
                await MainActor.run {
                    self.isUpdatingLanguageCache = false
                    ProxyNotificationManager.shared.recordUpdates(error.localizedDescription)
                    self.appendLog("[更新] 更新失败：\(error.localizedDescription)")
                    self.showFeedback(.error, "更新未全部完成，请查看日志")
                }
            }
        }
    }

    // MARK: - AI MCP 服务与桥接插件

    func startMcpHealthPollingIfNeeded() {
        stopMcpHealthPolling()
        guard config.mcpEnabled else { return }
        pollMcpHealthOnce()
        mcpHealthTimer = Timer.scheduledTimer(withTimeInterval: 3.0, repeats: true) { [weak self] _ in
            Task { @MainActor in
                self?.pollMcpHealthOnce()
            }
        }
    }

    func stopMcpHealthPolling() {
        mcpHealthTimer?.invalidate()
        mcpHealthTimer = nil
        mcpServerOnline = false
        mcpBridgeConnected = false
        mcpBridgeFileName = ""
        mcpBridgeReadOnly = false
    }

    func pollMcpHealthOnce() {
        guard config.mcpEnabled, phase == .running || phase == .starting else {
            mcpServerOnline = false
            mcpBridgeConnected = false
            return
        }
        let port = config.mcpPort
        guard let url = URL(string: "http://127.0.0.1:\(port)/health") else { return }
        var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 1.5)
        req.httpMethod = "GET"

        let id = serviceID
        Task { [weak self] in
            let health: McpHealthResponse?
            do {
                let (data, response) = try await URLSession.shared.data(for: req)
                let decoded = try JSONDecoder().decode(McpHealthResponse.self, from: data)
                health = (response as? HTTPURLResponse)?.statusCode == 200 &&
                    decoded.ok && decoded.server == "figcn-mcp" ? decoded : nil
            } catch {
                health = nil
            }
            guard let self, self.serviceID == id, self.config.mcpEnabled,
                  self.phase == .starting || self.phase == .running else { return }
            self.mcpServerOnline = health != nil
            self.mcpVersions = health?.versionStatus ?? "请升级 FigCN 内核"
            self.mcpBridgeConnected = health?.bridgeConnected ?? false
            self.mcpBridgeFileName = health?.bridgeInfo?.fileName ?? ""
            self.mcpBridgeReadOnly = health?.bridgeInfo?.readOnly ?? false
        }
    }

    func copyMcpConfig(_ text: String, for preset: McpClientPreset) -> Bool {
        NSPasteboard.general.clearContents()
        guard NSPasteboard.general.setString(text, forType: .string) else {
            showFeedback(.error, "复制失败，请重试。")
            return false
        }
        showFeedback(.success, preset == .doubao ? "已复制，请粘贴到豆包的本地工作模式。" : "已复制到剪贴板")
        return true
    }

    var bridgePluginInstallDir: URL {
        FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent(".figcn/plugin-bridge")
    }

    func resolveBundledBridgePluginDirectory() -> URL? {
        let fm = FileManager.default
        if let res = Bundle.main.resourceURL?.appendingPathComponent("plugin-bridge"),
           fm.fileExists(atPath: res.appendingPathComponent("manifest.json").path) {
            return res
        }
        let candidates = [
            URL(fileURLWithPath: fm.currentDirectoryPath).appendingPathComponent("mcp/plugin-bridge"),
            URL(fileURLWithPath: fm.currentDirectoryPath).deletingLastPathComponent().appendingPathComponent("mcp/plugin-bridge"),
            URL(fileURLWithPath: "/Users/kailous/Documents/Repos/FigCN/mcp/plugin-bridge"),
        ]
        for url in candidates where fm.fileExists(atPath: url.appendingPathComponent("manifest.json").path) {
            return url
        }
        return nil
    }

    /// 将内置桥接插件同步到固定目录 ~/.figcn/plugin-bridge，避免升级 App 后路径失效
    @discardableResult
    func syncBundledBridgePlugin() -> URL? {
        let dest = bridgePluginInstallDir
        if let src = resolveBundledBridgePluginDirectory() {
            do {
                try BridgeFiles.install(BridgeFiles.read(src), to: dest)
                return dest
            } catch {
                appendLog("[MCP] 内置插件同步失败：\(error.localizedDescription)")
            }
        }
        return BridgeFiles.valid(BridgeFiles.read(dest)) ? dest : nil
    }

    func managePack(_ action: String) {
        guard !isUpdatingBridgePlugin else { return }
        isUpdatingBridgePlugin = true
        Task {
            defer { isUpdatingBridgePlugin = false }
            do {
                let message = try await Task.detached {
                    var args = ["mcp-pack", action]
                    let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
                    defer { try? FileManager.default.removeItem(at: file) }
                    if action == "install" || action == "check" {
                        let resource = action == "check" ? "mcp-version.json" : "mcp-pack.json"
                        let url = URL(string: "https://figcn.rainforest.org.cn/" + resource)!
                        let (data, response) = try await URLSession.shared.data(for: URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 15))
                        guard (response as? HTTPURLResponse)?.statusCode == 200, data.count < 4000000 else { throw URLError(.badServerResponse) }
                        try data.write(to: file, options: .atomic)
                        args.append(file.path)
                    }
                    return try CoreProcessManager.runOneShot(args)
                }.value
                packStatus = message
                if action == "install" || action == "rollback" { showFeedback(.success, message) }
            } catch {
                packStatus = "能力包操作失败，已保留本地文件。"+error.localizedDescription
            }
            appendLog("[MCP] " + packStatus)
        }
    }

    func openBridgePluginFolder() {
        let dest = bridgePluginInstallDir
        if let dir = BridgeFiles.valid(BridgeFiles.read(dest)) ? dest : syncBundledBridgePlugin() {
            let manifest = dir.appendingPathComponent("manifest.json")
            NSWorkspace.shared.activateFileViewerSelecting([manifest])
            showFeedback(.info, "已定位 ~/.figcn/plugin-bridge/manifest.json（导入一次永久生效）")
        } else {
            showFeedback(.error, "未能初始化 ~/.figcn/plugin-bridge，请点击「同步插件」")
        }
    }

    func quitApp() {
        NSApplication.shared.terminate(nil)
    }
}
