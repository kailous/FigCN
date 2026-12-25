import AppKit
import Foundation
import SwiftUI

@MainActor
final class AppState: ObservableObject {
    @Published var phase: ProxyPhase = .idle
    @Published var config: AppConfig = AppConfig()
    @Published var logs: [String] = []
    @Published var caInstalled: Bool = CertManager.isCATrusted
    @Published private(set) var certificateWarning = false
    private var certificateFailures = CertificateFailureMonitor()
    @Published var proxyHijacked: Bool = false
    @Published var hasLeftoverBackup: Bool = false
    @Published var isDetectingUpstream: Bool = false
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
    @Published var mcpBridgeConnected: Bool = false
    @Published var mcpBridgeFileName: String = ""
    @Published var mcpBridgeReadOnly: Bool = false
    @Published var isUpdatingBridgePlugin: Bool = false

    var appVersion: String {
        Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "4.1.3"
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
    private var lastHijackNotificationDate: Date?
    private var lastNotifiedUpdateVersion: String?

    private static let hijackDebounceInterval: TimeInterval = 2.5
    private static let hijackNotifyCooldown: TimeInterval = 60
    private static let figmaReminderCooldown: TimeInterval = 15 * 60
    private static let ignoredUpdateVersionKey = "FigCN.ignoredUpdateVersion"
    private static let updateCheckInterval: TimeInterval = 12 * 3600

    private var configFileURL: URL {
        let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first!
        return appSupport.appendingPathComponent("FigCN/config.json")
    }

    init() {
        loadConfig()
        config.launchAtLogin = LaunchAtLoginManager.isEnabled
        syncBundledBridgePlugin()
        loadCachedSpeedSummary()
        checkLeftoverBackupOnLaunch()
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
                if self.phase == .running || self.phase == .starting {
                    self.coreManager.stop()
                    self.clearHijackState(logRecovery: false)
                    if SystemProxyManager.hasBackupFile {
                        try? SystemProxyManager.restoreSystemProxy()
                    }
                    self.phase = .idle
                }

                try UpdateChecker.launchReplacementScript(
                    newAppURL: prepared.newAppURL,
                    tempDir: prepared.tempDir
                )
                NSApplication.shared.terminate(nil)
            } catch {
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
    }

    func saveConfig() {
        configSaveWorkItem?.cancel()
        let snapshot = config
        let url = configFileURL
        let item = DispatchWorkItem {
            let dir = url.deletingLastPathComponent()
            try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            if let data = try? JSONEncoder().encode(snapshot) {
                try? data.write(to: url)
            }
        }
        configSaveWorkItem = item
        DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + 0.2, execute: item)
    }

    private func checkLeftoverBackupOnLaunch() {
        if SystemProxyManager.hasBackupFile {
            let snap = SystemProxyManager.getCurrentProxy()
            if snap.isPointingTo(host: config.listenHost, port: config.port) {
                hasLeftoverBackup = true
                appendLog("[恢复提示] 检测到上次异常退出遗留的系统代理配置，可点击“恢复系统代理”还原。")
            }
        }
    }

    private func startProxyWatcher() {
        proxyWatcher.start { [weak self] in
            guard let self else { return }
            Task { @MainActor in
                self.evaluateProxyOwnership()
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
                clearHijackState(logRecovery: true)
            }
            return
        }

        // 已经处于被接管状态时，不重复触发通知
        if proxyHijacked {
            return
        }

        // 防抖：等待 2.5 秒再次确认，避免其他代理工具连续改写时误报或连弹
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
        guard phase == .running, !proxyHijacked else { return }
        let snap = SystemProxyManager.getCurrentProxy()
        guard !snap.isPointingTo(host: config.listenHost, port: config.port) else { return }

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
        hijackMutedForCurrentSession = false
        ProxyNotificationManager.shared.clearProxyHijackedNotification()
        if logRecovery && wasHijacked {
            appendLog("[系统代理] 已重新指向 FigCN (\(config.listenHost):\(config.port))。")
        }
    }

    func ignoreCurrentHijack() {
        guard proxyHijacked else { return }
        hijackMutedForCurrentSession = true
        ProxyNotificationManager.shared.clearProxyHijackedNotification()
        appendLog("[系统代理] 已忽略本次被接管提醒。")
    }

    func toggleUpstream(_ enabled: Bool) {
        config.upstreamEnabled = enabled
        if enabled {
            let snap = SystemProxyManager.getCurrentProxy()
            if snap.isPointingTo(host: config.listenHost, port: config.port) {
                config.upstreamEnabled = false
                statusBanner = "检测到系统代理已指向本程序，请先停止并恢复系统代理后再开启上游。"
                appendLog("[上游] 阻止开启上游代理：当前系统代理指向自身端口，避免死循环。")
                saveConfig()
                return
            }
            saveConfig()
            if config.upstream.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                detectUpstream()
            }
        } else {
            saveConfig()
        }
    }

    func detectUpstream() {
        guard !isDetectingUpstream else { return }
        isDetectingUpstream = true
        statusBanner = nil
        let selfHost = config.listenHost
        let selfPort = config.port
        appendLog("[探测] 正在检测系统代理与常见本地端口（自动跳过 \(selfHost):\(selfPort)）…")

        Task.detached {
            do {
                let raw = try CoreProcessManager.runOneShot([
                    "detect-upstream",
                    "--self-host", selfHost,
                    "--self-port", String(selfPort)
                ])
                guard let data = raw.data(using: .utf8) else { return }
                let res = try JSONDecoder().decode(DetectResult.self, from: data)
                await MainActor.run {
                    self.isDetectingUpstream = false
                    if !res.upstream.isEmpty {
                        self.config.upstream = res.upstream
                        self.saveConfig()
                        if let name = res.client_name, !name.isEmpty {
                            self.appendLog("[探测] 发现 \(name)（\(res.upstream)）")
                            self.showFeedback(.success, "已侦测到 \(name)（\(res.upstream)）")
                        } else {
                            self.appendLog("[探测] 发现上游代理(\(res.source))：\(res.upstream)")
                            self.showFeedback(.success, "已侦测到上游代理：\(res.upstream)")
                        }
                    } else {
                        self.appendLog("[探测] 未发现可用上游代理（若使用 TUN 模式可直接启动）。")
                        self.showFeedback(.info, "未侦测到可用上游代理（TUN 模式可直接启动）")
                    }
                    if res.skipped_self {
                        self.appendLog("[探测] 已自动忽略指向自身监听端口的残留系统代理。")
                    }
                }
            } catch {
                await MainActor.run {
                    self.isDetectingUpstream = false
                    self.appendLog("[探测] 失败：\(error.localizedDescription)")
                    self.showFeedback(.error, "侦测上游失败：\(error.localizedDescription)")
                }
            }
        }
    }

    func startProxy() {
        guard !phase.isBusy, phase != .running else { return }
        statusBanner = nil

        let host = config.listenHost.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            ? "127.0.0.1"
            : config.listenHost.trimmingCharacters(in: .whitespacesAndNewlines)
        let port = config.port

        // 启动前自动检测：若用户未手动配上游，但系统当前已启用其他代理（如 Clash/Mihomo/Surge），自动串联避免断网
        if !config.upstreamEnabled || config.upstream.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            let snap = SystemProxyManager.getCurrentProxy()
            if !snap.isPointingTo(host: host, port: port) {
                var detectedHost = ""
                var detectedPort: Int? = nil
                if snap.httpsEnabled, !snap.httpsHost.isEmpty, let p = snap.httpsPort {
                    detectedHost = snap.httpsHost
                    detectedPort = p
                } else if snap.httpEnabled, !snap.httpHost.isEmpty, let p = snap.httpPort {
                    detectedHost = snap.httpHost
                    detectedPort = p
                }
                if !detectedHost.isEmpty, let p = detectedPort,
                   !LoopbackHelper.isSameEndpoint(detectedHost, p, host, port) {
                    let detectedURL = "http://\(detectedHost):\(p)"
                    config.upstreamEnabled = true
                    config.upstream = detectedURL
                    saveConfig()
                    appendLog("[上游] 自动检测到当前系统代理 \(detectedURL)，已自动串联。")
                    showFeedback(.info, "已自动串联上游代理 (\(detectedHost):\(p))")
                }
            }
        }

        let upstream = config.upstreamEnabled ? config.upstream.trimmingCharacters(in: .whitespacesAndNewlines) : ""

        // 防回环校验
        if config.upstreamEnabled && !upstream.isEmpty, let url = URL(string: upstream), let uHost = url.host {
            let defaultPort = url.scheme == "https" ? 443 : (url.scheme?.hasPrefix("socks") == true ? 1080 : 80)
            let uPort = url.port ?? defaultPort
            if LoopbackHelper.isSameEndpoint(uHost, uPort, host, port) {
                phase = .error("上游代理与监听端口冲突")
                statusBanner = "上游代理不能指向当前监听地址 \(host):\(port)。"
                appendLog("[错误] 拒绝启动：上游代理 \(upstream) 与监听端口冲突。")
                return
            }
        }

        saveConfig()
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
                        self?.handleCoreLog(line)
                    }
                },
                onReady: { [weak self] in
                    Task { @MainActor in
                        guard let self else { return }
                        self.caInstalled = CertManager.isCATrusted
                        self.applySystemProxyAfterReady(host: host, port: port)
                        self.startMcpHealthPollingIfNeeded()
                    }
                },
                onExit: { [weak self] code in
                    Task { @MainActor in
                        guard let self else { return }
                        self.stopMcpHealthPolling()
                        if self.phase == .running || self.phase == .starting {
                            self.phase = code == 0 ? .idle : .error("内核退出(\(code))")
                            self.clearHijackState(logRecovery: false)
                            self.appendLog("[内核] 已退出，状态码: \(code)")
                        }
                    }
                }
            )
        } catch {
            phase = .error(error.localizedDescription)
            statusBanner = error.localizedDescription
            appendLog("[启动失败] \(error.localizedDescription)")
        }
    }

    private func applySystemProxyAfterReady(host: String, port: Int) {
        appendLog("[系统代理] 内核已就绪，正在设置系统代理为 \(host):\(port)…")
        Task.detached {
            do {
                try SystemProxyManager.setSystemProxy(host: host, port: port)
                await MainActor.run {
                    self.phase = .running
                    self.hasLeftoverBackup = false
                    self.clearHijackState(logRecovery: false)
                    self.appendLog("[系统代理] 设置完成，FigCN 已开始工作。")
                }
            } catch {
                await MainActor.run {
                    self.phase = .running
                    self.statusBanner = "内核已启动，但系统代理设置失败：\(error.localizedDescription)"
                    self.appendLog("[系统代理] 设置失败：\(error.localizedDescription)")
                }
            }
        }
    }

    func reclaimSystemProxy() {
        let host = config.listenHost
        let port = config.port
        Task.detached {
            do {
                try SystemProxyManager.setSystemProxy(host: host, port: port)
                await MainActor.run {
                    self.clearHijackState(logRecovery: false)
                    self.appendLog("[系统代理] 已重新接管系统代理。")
                    self.showFeedback(.success, "已重新接管系统代理")
                }
            } catch {
                await MainActor.run {
                    self.appendLog("[系统代理] 重新接管失败：\(error.localizedDescription)")
                    self.showFeedback(.error, "重新接管失败：\(error.localizedDescription)")
                }
            }
        }
    }

    func stopProxy() {
        guard phase == .running || phase == .starting else { return }
        phase = .stopping
        certificateWarning = false
        appendLog("[停止] 正在停止代理内核…")
        stopMcpHealthPolling()
        coreManager.stop()
        clearHijackState(logRecovery: false)

        Task.detached {
            if SystemProxyManager.hasBackupFile {
                do {
                    try SystemProxyManager.restoreSystemProxy()
                    await MainActor.run {
                        self.hasLeftoverBackup = false
                        self.phase = .idle
                        self.appendLog("[系统代理] 已恢复此前备份的系统代理。")
                    }
                } catch {
                    await MainActor.run {
                        self.phase = .idle
                        self.statusBanner = "代理已停止，但恢复系统代理失败：\(error.localizedDescription)"
                        self.appendLog("[系统代理] 恢复失败：\(error.localizedDescription)")
                    }
                }
            } else {
                await MainActor.run {
                    self.phase = .idle
                    self.appendLog("[停止] 代理已停止。")
                }
            }
        }
    }

    func restoreSystemProxyManually() {
        guard !isRestoringProxy else { return }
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

    func clearFigmaCache() {
        let res = FigmaCacheManager.clearCache()
        if res.failedMessages.isEmpty {
            appendLog("[缓存] 已清理 \(res.clearedCount) 个 Figma 缓存目录。")
            if res.clearedCount > 0 {
                showFeedback(.success, "已清理 \(res.clearedCount) 个 Figma 缓存目录，重启 Figma 后生效")
            } else {
                showFeedback(.info, "未发现需要清理的 Figma 缓存")
            }
        } else {
            appendLog("[缓存] 部分清理失败：\(res.failedMessages.joined(separator: "; "))")
            showFeedback(.error, "部分缓存清理失败，请先完全退出 Figma 后重试")
        }
    }

    func runSpeedtest() {
        guard !isTestingSpeed else { return }
        isTestingSpeed = true
        let upstream = config.upstreamEnabled ? config.upstream.trimmingCharacters(in: .whitespacesAndNewlines) : ""
        if upstream.isEmpty {
            appendLog("[智能加速] 正在测速优选 Figma 直连节点 IP…")
        } else {
            appendLog("[智能加速] 正在对比直连与上游代理（\(upstream)）速度…")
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
        let upstream = config.upstreamEnabled ? config.upstream.trimmingCharacters(in: .whitespacesAndNewlines) : ""
        appendLog("[语言包] 正在拉取最新中文语言包到本地缓存…")
        Task.detached {
            do {
                var args = ["update-cache"]
                if !upstream.isEmpty {
                    args += ["--upstream", upstream]
                }
                let out = try CoreProcessManager.runOneShot(args)
                await MainActor.run {
                    self.isUpdatingLanguageCache = false
                    for line in out.split(separator: "\n") {
                        self.appendLog(String(line))
                    }
                    self.appendLog("[语言包] 本地缓存更新完成。")
                    self.showFeedback(.success, "中文语言包已更新至最新缓存")
                }
            } catch {
                await MainActor.run {
                    self.isUpdatingLanguageCache = false
                    self.appendLog("[语言包] 更新失败：\(error.localizedDescription)")
                    self.showFeedback(.error, "语言包更新失败：\(error.localizedDescription)")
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

        Task.detached {
            do {
                let (data, resp) = try await URLSession.shared.data(for: req)
                guard let http = resp as? HTTPURLResponse, http.statusCode == 200 else {
                    await MainActor.run {
                        self.mcpServerOnline = false
                        self.mcpBridgeConnected = false
                    }
                    return
                }
                let decoded = try JSONDecoder().decode(McpHealthResponse.self, from: data)
                await MainActor.run {
                    self.mcpServerOnline = decoded.ok
                    self.mcpBridgeConnected = decoded.bridgeConnected
                    self.mcpBridgeFileName = decoded.bridgeInfo?.fileName ?? ""
                    self.mcpBridgeReadOnly = decoded.bridgeInfo?.readOnly ?? false
                }
            } catch {
                await MainActor.run {
                    self.mcpServerOnline = false
                    self.mcpBridgeConnected = false
                }
            }
        }
    }

    func copyMcpConfig(for preset: McpClientPreset) {
        let text = preset.configSnippet(port: config.mcpPort)
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
        showFeedback(.success, "已复制 \(preset.rawValue) 配置")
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
            URL(fileURLWithPath: fm.currentDirectoryPath).appendingPathComponent("plugin-bridge"),
            URL(fileURLWithPath: fm.currentDirectoryPath).deletingLastPathComponent().appendingPathComponent("plugin-bridge"),
            URL(fileURLWithPath: "/Users/kailous/Documents/Repos/FigCN/plugin-bridge"),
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

    /// 直接从 GitHub 仓库拉取最新 FigCN Bridge 插件文件到固定目录 ~/.figcn/plugin-bridge
    func updateBridgePluginFromRepo() {
        guard !isUpdatingBridgePlugin else { return }
        isUpdatingBridgePlugin = true
        let dest = bridgePluginInstallDir
        appendLog("[MCP] 正在从 GitHub 仓库同步最新 FigCN Bridge 插件到 \(dest.path)…")

        Task {
            let base = "https://raw.githubusercontent.com/kailous/FigCN/main/plugin-bridge/"
            var files: [String: Data] = [:]
            for name in BridgeFiles.required + BridgeFiles.icons {
                guard let url = URL(string: base + name) else { continue }
                var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 15)
                req.setValue("FigCN-Updater", forHTTPHeaderField: "User-Agent")
                do {
                    let (data, resp) = try await URLSession.shared.data(for: req)
                    if let http = resp as? HTTPURLResponse, http.statusCode == 200, !data.isEmpty {
                        files[name] = data
                    }
                } catch {
                    appendLog("[MCP] 下载 \(name) 失败：\(error.localizedDescription)")
                }
            }

            isUpdatingBridgePlugin = false
            do {
                try BridgeFiles.install(files, to: dest)
                appendLog("[MCP] 已校验并同步 Bridge 到 \(dest.path)")
                showFeedback(.success, "FigCN Bridge 已同步到最新版（免重新导入）")
            } catch {
                appendLog("[MCP] 远端插件同步失败：\(error.localizedDescription)")
                if BridgeFiles.valid(BridgeFiles.read(dest)) {
                    showFeedback(.info, "同步失败，已保留现有插件")
                } else if syncBundledBridgePlugin() != nil {
                    showFeedback(.info, "同步失败，已恢复内置插件")
                } else {
                    showFeedback(.error, "Bridge 文件不完整，请重新安装 FigCN")
                }
            }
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
        stopMcpHealthPolling()
        if phase == .running || phase == .starting {
            coreManager.stop()
            if SystemProxyManager.hasBackupFile {
                try? SystemProxyManager.restoreSystemProxy()
            }
        }
        NSApplication.shared.terminate(nil)
    }
}
