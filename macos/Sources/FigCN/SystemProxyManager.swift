import Foundation
import SystemConfiguration

import ProxyPolicy

final class SystemProxyWatcher {
    private var store: SCDynamicStore?
    private var runLoopSource: CFRunLoopSource?
    private var onChange: (() -> Void)?

    func start(onChange: @escaping () -> Void) {
        stop()
        self.onChange = onChange

        var context = SCDynamicStoreContext(
            version: 0,
            info: UnsafeMutableRawPointer(Unmanaged.passUnretained(self).toOpaque()),
            retain: nil,
            release: nil,
            copyDescription: nil
        )

        let callback: SCDynamicStoreCallBack = { _, _, info in
            guard let info else { return }
            let watcher = Unmanaged<SystemProxyWatcher>.fromOpaque(info).takeUnretainedValue()
            DispatchQueue.main.async {
                watcher.onChange?()
            }
        }

        guard let dynamicStore = SCDynamicStoreCreate(
            nil,
            "com.rainforest.figcn.proxywatcher" as CFString,
            callback,
            &context
        ) else {
            return
        }

        let keys = ["State:/Network/Global/Proxies"] as CFArray
        SCDynamicStoreSetNotificationKeys(dynamicStore, keys, nil)

        if let source = SCDynamicStoreCreateRunLoopSource(nil, dynamicStore, 0) {
            CFRunLoopAddSource(CFRunLoopGetMain(), source, .commonModes)
            self.store = dynamicStore
            self.runLoopSource = source
        }
    }

    func stop() {
        if let source = runLoopSource {
            CFRunLoopRemoveSource(CFRunLoopGetMain(), source, .commonModes)
        }
        runLoopSource = nil
        store = nil
        onChange = nil
    }

    deinit {
        stop()
    }
}

enum SystemProxyManager {
    private static let installedHelperPath = "/Library/Application Support/FigCN/figcn-proxy-helper"

    static var backupFileURL: URL {
        let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first!
        return appSupport.appendingPathComponent("FigCN/proxy-backup.json")
    }

    static var hasBackupFile: Bool {
        FileManager.default.fileExists(atPath: backupFileURL.path)
    }

    private static var bundledHelperURL: URL? {
        if let res = Bundle.main.resourceURL?.appendingPathComponent("figcn-proxy-helper"),
           FileManager.default.isExecutableFile(atPath: res.path) {
            return res
        }
        let dev = URL(fileURLWithPath: "/Users/kailous/Documents/Repos/FigCN/macos/.build/release/figcn-proxy-helper")
        if FileManager.default.isExecutableFile(atPath: dev.path) {
            return dev
        }
        return nil
    }

    private static var isHelperReady: Bool {
        guard let attrs = try? FileManager.default.attributesOfItem(atPath: installedHelperPath),
              let uid = attrs[.ownerAccountID] as? NSNumber,
              let perms = attrs[.posixPermissions] as? NSNumber else {
            return false
        }
        return uid.intValue == 0 && (perms.intValue & 0o4000) != 0 &&
            (try? runCommand(installedHelperPath, ["policy-version"]))?.trimmingCharacters(in: .whitespacesAndNewlines) == "2"
    }

    private static func ensureHelperInstalled() -> Bool {
        if isHelperReady {
            return true
        }
        guard let src = bundledHelperURL else { return false }
        let dir = "/Library/Application Support/FigCN"
        let cmds = [
            "mkdir -p \(shellQuote(dir))",
            "cp -f \(shellQuote(src.path)) \(shellQuote(installedHelperPath))",
            "chown root:wheel \(shellQuote(installedHelperPath))",
            "chmod 4755 \(shellQuote(installedHelperPath))"
        ]
        do {
            try runAsAdminBatch(cmds)
            return isHelperReady
        } catch {
            return false
        }
    }

    static func getCurrentProxy() -> SystemProxySnapshot {
        var snap = SystemProxySnapshot()
        guard let output = try? runCommand("/usr/sbin/scutil", ["--proxy"]) else {
            return snap
        }
        var kv: [String: String] = [:]
        for line in output.split(separator: "\n") {
            let parts = line.split(separator: ":", maxSplits: 1)
            if parts.count == 2 {
                kv[parts[0].trimmingCharacters(in: .whitespaces)] =
                    parts[1].trimmingCharacters(in: .whitespaces)
            }
        }
        snap.httpEnabled = kv["HTTPEnable"] == "1"
        snap.httpHost = kv["HTTPProxy"] ?? ""
        snap.httpPort = kv["HTTPPort"].flatMap(Int.init)
        snap.httpsEnabled = kv["HTTPSEnable"] == "1"
        snap.httpsHost = kv["HTTPSProxy"] ?? ""
        snap.httpsPort = kv["HTTPSPort"].flatMap(Int.init)
        snap.pacEnabled = kv["ProxyAutoConfigEnable"] == "1"
        snap.pacURL = kv["ProxyAutoConfigURLString"] ?? ""
        return snap
    }

    static func setSystemProxy(host: String, port: Int) throws {
        let services = try listNetworkServices()
        var backupMap: [String: NetworkServiceBackup] = [:]

        let previous = hasBackupFile ? try JSONDecoder().decode(ProxyBackupFile.self, from: Data(contentsOf: backupFileURL)) : nil
        if let previous, previous.owned == nil {
            throw NSError(domain: "FigCN", code: 3, userInfo: [NSLocalizedDescriptionKey: "请先在设置中恢复旧版系统代理备份"])
        }
        for svc in services {
            let current = try snapshot(svc)
            if let original = previous?.services[svc], let owned = previous?.owned {
                backupMap[svc] = current.merging(original: original, owned: owned)
            } else {
                backupMap[svc] = current
            }
        }
        let backup = ProxyBackupFile(services: backupMap, owned: Endpoint(host: host, port: port))
        try FileManager.default.createDirectory(at: backupFileURL.deletingLastPathComponent(), withIntermediateDirectories: true)
        try JSONEncoder().encode(backup).write(to: backupFileURL, options: .atomic)

        if ensureHelperInstalled() {
            _ = try runCommand(installedHelperPath, ["set", host, String(port)])
            return
        }

        var cmds: [String] = []
        for svc in services {
            let q = shellQuote(svc)
            cmds.append("networksetup -setautoproxystate \(q) off")
            cmds.append("networksetup -setwebproxy \(q) \(shellQuote(host)) \(port)")
            cmds.append("networksetup -setwebproxystate \(q) on")
            cmds.append("networksetup -setsecurewebproxy \(q) \(shellQuote(host)) \(port)")
            cmds.append("networksetup -setsecurewebproxystate \(q) on")
        }

        try runAsAdminBatch(cmds)
    }

    // Enqueue reclaims before any subsequent stop or exit restores the backup.
    static let reclaimQueue = DispatchQueue(label: "FigCN.proxy.reclaim")

    static func restoreSystemProxy() throws {
        try reclaimQueue.sync { try restoreBackup() }
    }

    private static func snapshot(_ service: String) throws -> NetworkServiceBackup {
        try NetworkServiceBackup { try runCommand("/usr/sbin/networksetup", [$0, service]) }
    }

    // All automatic releases run on reclaimQueue, after any in-flight set.
    static func releaseIfOwned() throws {
        guard hasBackupFile else { return }
        try restoreBackup(automatic: true)
    }

    private static func restoreBackup(automatic: Bool = false) throws {
        let backup = try JSONDecoder().decode(ProxyBackupFile.self, from: Data(contentsOf: backupFileURL))
        if automatic && backup.owned == nil { return }
        if isHelperReady {
            _ = try runCommand(installedHelperPath, ["restore", backupFileURL.path])
        } else {
            var commands = [String]()
            for svc in try listNetworkServices() {
                guard let original = backup.services[svc] else { continue }
                let args = original.restoreCommands(service: svc, current: try snapshot(svc), owned: backup.owned)
                commands += args.map { "/usr/sbin/networksetup " + $0.map(shellQuote).joined(separator: " ") }
            }
            if !commands.isEmpty { try runAsAdminBatch(commands) }
        }
        try FileManager.default.removeItem(at: backupFileURL)
    }

    private static func listNetworkServices() throws -> [String] {
        let output = try runCommand("/usr/sbin/networksetup", ["-listallnetworkservices"])
        return output
            .split(separator: "\n")
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty && !$0.hasPrefix("An asterisk") && !$0.hasPrefix("*") }
    }

    private static func runAsAdminBatch(_ cmds: [String]) throws {
        let joined = cmds.joined(separator: " && ")
        let escaped = joined
            .replacingOccurrences(of: "\\", with: "\\\\")
            .replacingOccurrences(of: "\"", with: "\\\"")
        let script = "do shell script \"\(escaped)\" with administrator privileges"
        _ = try runCommand("/usr/bin/osascript", ["-e", script])
    }

    private static func runCommand(_ launchPath: String, _ args: [String]) throws -> String {
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: launchPath)
        proc.arguments = args
        let pipe = Pipe()
        let errPipe = Pipe()
        proc.standardOutput = pipe
        proc.standardError = errPipe
        try proc.run()
        proc.waitUntilExit()
        let out = String(data: pipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
        if proc.terminationStatus != 0 {
            let err = String(data: errPipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
            throw NSError(
                domain: "FigCN.Command",
                code: Int(proc.terminationStatus),
                userInfo: [NSLocalizedDescriptionKey: err.isEmpty ? out : err]
            )
        }
        return out
    }

    private static func shellQuote(_ s: String) -> String {
        "'\(s.replacingOccurrences(of: "'", with: "'\\''"))'"
    }
}
