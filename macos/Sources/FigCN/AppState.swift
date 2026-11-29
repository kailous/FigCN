import AppKit
import Foundation
import SwiftUI

@MainActor
final class AppState: ObservableObject {
    @Published var phase: ProxyPhase = .idle
    @Published var config: AppConfig = AppConfig()
    @Published var logs: [String] = []
    @Published var caInstalled: Bool = CertManager.isCATrusted
    @Published var proxyHijacked: Bool = false
    @Published var hasLeftoverBackup: Bool = false
    @Published var isDetectingUpstream: Bool = false
    @Published var statusBanner: String?
    @Published var showLogs: Bool = false

    var appVersion: String {
        Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "2.0.0"
    }

    private let coreManager = CoreProcessManager()
    private let proxyWatcher = SystemProxyWatcher()
    private var configSaveWorkItem: DispatchWorkItem?

    private var configFileURL: URL {
        let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first!
        return appSupport.appendingPathComponent("FigCN/config.json")
    }

    init() {
        loadConfig()
        checkLeftoverBackupOnLaunch()
        startProxyWatcher()
    }

    func appendLog(_ line: String) {
        let trimmed = line.trimmingCharacters(in: .newlines)
        guard !trimmed.isEmpty else { return }
        logs.append(trimmed)
        if logs.count > 300 {
            logs.removeFirst(logs.count - 300)
        }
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

    private func evaluateProxyOwnership() {
        guard phase == .running else {
            proxyHijacked = false
            return
        }
        let snap = SystemProxyManager.getCurrentProxy()
        let stillOurs = snap.isPointingTo(host: config.listenHost, port: config.port)
        if !stillOurs && !proxyHijacked {
            proxyHijacked = true
            appendLog("[警告] 系统代理已被其他工具（如 Clash/Surge）改写，FigCN 汉化可能暂时失效。")
        } else if stillOurs && proxyHijacked {
            proxyHijacked = false
            appendLog("[系统代理] 已重新指向 FigCN (\(config.listenHost):\(config.port))。")
        }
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
                        } else {
                            self.appendLog("[探测] 发现上游代理(\(res.source))：\(res.upstream)")
                        }
                    } else {
                        self.appendLog("[探测] 未发现可用上游代理（若使用 TUN 模式可直接启动）。")
                    }
                    if res.skipped_self {
                        self.appendLog("[探测] 已自动忽略指向自身监听端口的残留系统代理。")
                    }
                }
            } catch {
                await MainActor.run {
                    self.isDetectingUpstream = false
                    self.appendLog("[探测] 失败：\(error.localizedDescription)")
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
        appendLog("[启动] 正在启动 figcn-core (\(host):\(port))…")

        do {
            try coreManager.start(
                host: host,
                port: port,
                upstream: upstream.isEmpty ? nil : upstream,
                onLog: { [weak self] line in
                    Task { @MainActor in
                        self?.appendLog(line)
                    }
                },
                onReady: { [weak self] in
                    Task { @MainActor in
                        guard let self else { return }
                        self.caInstalled = CertManager.isCATrusted
                        self.applySystemProxyAfterReady(host: host, port: port)
                    }
                },
                onExit: { [weak self] code in
                    Task { @MainActor in
                        guard let self else { return }
                        if self.phase == .running || self.phase == .starting {
                            self.phase = code == 0 ? .idle : .error("内核退出(\(code))")
                            self.proxyHijacked = false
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
                    self.proxyHijacked = false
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
                    self.proxyHijacked = false
                    self.appendLog("[系统代理] 已重新接管系统代理。")
                }
            } catch {
                await MainActor.run {
                    self.appendLog("[系统代理] 重新接管失败：\(error.localizedDescription)")
                }
            }
        }
    }

    func stopProxy() {
        guard phase == .running || phase == .starting else { return }
        phase = .stopping
        appendLog("[停止] 正在停止代理内核…")
        coreManager.stop()
        proxyHijacked = false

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
        Task.detached {
            do {
                try SystemProxyManager.restoreSystemProxy()
                await MainActor.run {
                    self.hasLeftoverBackup = false
                    self.proxyHijacked = false
                    self.statusBanner = nil
                    self.appendLog("[系统代理] 已手动恢复备份的系统代理。")
                }
            } catch {
                await MainActor.run {
                    self.statusBanner = "恢复系统代理失败：\(error.localizedDescription)"
                    self.appendLog("[系统代理] 恢复失败：\(error.localizedDescription)")
                }
            }
        }
    }

    func installCA() {
        appendLog("[证书] 正在准备并安装 FigCN 根证书…")
        Task.detached {
            do {
                let certPath = try CoreProcessManager.runOneShot(["init-ca"])
                let msg = try CertManager.installCA(certPath: certPath)
                await MainActor.run {
                    self.caInstalled = true
                    self.statusBanner = nil
                    self.appendLog("[证书] \(msg)")
                }
            } catch {
                await MainActor.run {
                    self.statusBanner = "证书安装失败，请检查钥匙串访问：\(error.localizedDescription)"
                    self.appendLog("[证书] 安装失败：\(error.localizedDescription)")
                }
            }
        }
    }

    func clearFigmaCache() {
        let res = FigmaCacheManager.clearCache()
        if res.failedMessages.isEmpty {
            appendLog("[缓存] 已清理 \(res.clearedCount) 个 Figma 缓存目录。")
        } else {
            appendLog("[缓存] 部分清理失败：\(res.failedMessages.joined(separator: "; "))")
        }
    }

    func updateLanguageCache() {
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
                    for line in out.split(separator: "\n") {
                        self.appendLog(String(line))
                    }
                    self.appendLog("[语言包] 本地缓存更新完成。")
                }
            } catch {
                await MainActor.run {
                    self.appendLog("[语言包] 更新失败：\(error.localizedDescription)")
                }
            }
        }
    }

    func quitApp() {
        if phase == .running || phase == .starting {
            coreManager.stop()
            if SystemProxyManager.hasBackupFile {
                try? SystemProxyManager.restoreSystemProxy()
            }
        }
        NSApplication.shared.terminate(nil)
    }
}
