import Foundation
import SystemConfiguration

struct NetworkServiceBackup: Codable {
    var webOutput: String
    var secOutput: String
    var autoURLOutput: String
    var autoStateOutput: String
}

struct ProxyBackupFile: Codable {
    var timestamp: TimeInterval
    var services: [String: NetworkServiceBackup]
}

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
        return uid.intValue == 0 && (perms.intValue & 0o4000) != 0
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

        for svc in services {
            let web = (try? runCommand("/usr/sbin/networksetup", ["-getwebproxy", svc])) ?? ""
            let sec = (try? runCommand("/usr/sbin/networksetup", ["-getsecurewebproxy", svc])) ?? ""
            let autoURL = (try? runCommand("/usr/sbin/networksetup", ["-getautoproxyurl", svc])) ?? ""
            let autoState = (try? runCommand("/usr/sbin/networksetup", ["-getautoproxystate", svc])) ?? ""
            backupMap[svc] = NetworkServiceBackup(
                webOutput: web,
                secOutput: sec,
                autoURLOutput: autoURL,
                autoStateOutput: autoState
            )
        }

        // 仅在不存在未恢复的备份时写入新备份，防止覆盖用户的原始代理配置
        if !hasBackupFile {
            let backup = ProxyBackupFile(timestamp: Date().timeIntervalSince1970, services: backupMap)
            let dir = backupFileURL.deletingLastPathComponent()
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            let data = try JSONEncoder().encode(backup)
            try data.write(to: backupFileURL)
        }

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

    private static func restoreBackup() throws {
        guard hasBackupFile else {
            throw NSError(domain: "FigCN", code: 1, userInfo: [NSLocalizedDescriptionKey: "没有找到代理备份文件"])
        }

        if isHelperReady {
            _ = try runCommand(installedHelperPath, ["restore", backupFileURL.path])
            try? FileManager.default.removeItem(at: backupFileURL)
            return
        }

        let data = try Data(contentsOf: backupFileURL)
        let backup = try JSONDecoder().decode(ProxyBackupFile.self, from: data)
        let services = try listNetworkServices()

        var cmds: [String] = []
        for svc in services {
            let q = shellQuote(svc)
            guard let snap = backup.services[svc] else {
                cmds.append("networksetup -setwebproxystate \(q) off")
                cmds.append("networksetup -setsecurewebproxystate \(q) off")
                cmds.append("networksetup -setautoproxystate \(q) off")
                continue
            }

            let webOn = snap.webOutput.range(of: #"Enabled:\s+Yes"#, options: [.regularExpression, .caseInsensitive]) != nil
            let wHost = firstMatch(snap.webOutput, pattern: #"Server:\s+(.+)"#)
            let wPort = firstMatch(snap.webOutput, pattern: #"Port:\s+(\d+)"#)
            if webOn, let wHost, let wPort, !wHost.isEmpty {
                cmds.append("networksetup -setwebproxy \(q) \(shellQuote(wHost)) \(wPort)")
                cmds.append("networksetup -setwebproxystate \(q) on")
            } else {
                cmds.append("networksetup -setwebproxystate \(q) off")
            }

            let secOn = snap.secOutput.range(of: #"Enabled:\s+Yes"#, options: [.regularExpression, .caseInsensitive]) != nil
            let sHost = firstMatch(snap.secOutput, pattern: #"Server:\s+(.+)"#)
            let sPort = firstMatch(snap.secOutput, pattern: #"Port:\s+(\d+)"#)
            if secOn, let sHost, let sPort, !sHost.isEmpty {
                cmds.append("networksetup -setsecurewebproxy \(q) \(shellQuote(sHost)) \(sPort)")
                cmds.append("networksetup -setsecurewebproxystate \(q) on")
            } else {
                cmds.append("networksetup -setsecurewebproxystate \(q) off")
            }

            let autoOn = snap.autoStateOutput.range(of: #"Yes"#, options: [.caseInsensitive]) != nil
            let autoURL = firstMatch(snap.autoURLOutput, pattern: #"URL:\s+(.+)"#)
            if autoOn, let autoURL, !autoURL.isEmpty, autoURL != "(null)" {
                cmds.append("networksetup -setautoproxyurl \(q) \(shellQuote(autoURL))")
                cmds.append("networksetup -setautoproxystate \(q) on")
            } else {
                cmds.append("networksetup -setautoproxystate \(q) off")
            }
        }

        if !cmds.isEmpty {
            try runAsAdminBatch(cmds)
        }
        try? FileManager.default.removeItem(at: backupFileURL)
    }

    private static func listNetworkServices() throws -> [String] {
        let output = try runCommand("/usr/sbin/networksetup", ["-listallnetworkservices"])
        return output
            .split(separator: "\n")
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty && !$0.hasPrefix("An asterisk") }
    }

    private static func runAsAdminBatch(_ cmds: [String]) throws {
        let joined = cmds.joined(separator: " ; ")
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

    private static func firstMatch(_ text: String, pattern: String) -> String? {
        guard let regex = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]) else {
            return nil
        }
        let range = NSRange(text.startIndex..., in: text)
        guard let match = regex.firstMatch(in: text, range: range),
              let r = Range(match.range(at: 1), in: text) else {
            return nil
        }
        return text[r].trimmingCharacters(in: .whitespacesAndNewlines)
    }
}
