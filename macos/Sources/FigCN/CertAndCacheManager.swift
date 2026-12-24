import AppKit
import Foundation

enum CertManager {
    static var defaultCertURL: URL {
        FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent(".figcn/ca/figcn-ca.cer")
    }

    static var certExists: Bool {
        FileManager.default.fileExists(atPath: defaultCertURL.path)
    }

    /// 检查证书是否已在系统或登录钥匙串中被信任
    static var isCATrusted: Bool {
        guard certExists else { return false }
        let adminOut = (try? runOutput("/usr/bin/security", ["dump-trust-settings", "-d"])) ?? ""
        if adminOut.contains("FigCN Local CA") {
            return true
        }
        let userOut = (try? runOutput("/usr/bin/security", ["dump-trust-settings"])) ?? ""
        if userOut.contains("FigCN Local CA") {
            return true
        }
        return false
    }

    static func installCA(certPath: String) throws -> String {
        // 优先安装到 System 钥匙串（确保 Electron / Chromium / Figma 桌面端无条件信任）
        let escapedCert = certPath
            .replacingOccurrences(of: "\\", with: "\\\\")
            .replacingOccurrences(of: "\"", with: "\\\"")
        let sysCmd = "security add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain \\\"\(escapedCert)\\\""
        let osa = "do shell script \"\(sysCmd)\" with administrator privileges"

        do {
            try run("/usr/bin/osascript", ["-e", osa])
            return "证书已安装到 System 钥匙串并设为始终信任。"
        } catch {
            // 回退到 login 钥匙串（注意：login 钥匙串不能带 -d 参数）
            let loginKeychain = FileManager.default.homeDirectoryForCurrentUser
                .appendingPathComponent("Library/Keychains/login.keychain-db")
            let keychainArg = FileManager.default.fileExists(atPath: loginKeychain.path)
                ? loginKeychain.path
                : "login.keychain"

            try run("/usr/bin/security", [
                "add-trusted-cert", "-r", "trustRoot",
                "-k", keychainArg, certPath
            ])
            return "证书已安装到 login 钥匙串并设为信任。"
        }
    }

    static func openKeychainAccess() {
        NSWorkspace.shared.open(URL(fileURLWithPath: "/System/Applications/Utilities/Keychain Access.app"))
    }

    private static func run(_ path: String, _ args: [String]) throws {
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: path)
        proc.arguments = args
        let errPipe = Pipe()
        proc.standardError = errPipe
        try proc.run()
        proc.waitUntilExit()
        if proc.terminationStatus != 0 {
            let err = String(data: errPipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? "未知错误"
            throw NSError(domain: "FigCN.Cert", code: Int(proc.terminationStatus), userInfo: [NSLocalizedDescriptionKey: err])
        }
    }

    private static func runOutput(_ path: String, _ args: [String]) throws -> String {
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: path)
        proc.arguments = args
        let outPipe = Pipe()
        proc.standardOutput = outPipe
        proc.standardError = Pipe()
        try proc.run()
        proc.waitUntilExit()
        return String(data: outPipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
    }
}

enum FigmaCacheManager {
    struct ClearResult {
        let clearedCount: Int
        let failedMessages: [String]
    }

    static func clearCache() -> ClearResult {
        let fm = FileManager.default
        let figmaRoot = fm.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/Application Support/Figma")
        let profileRoot = figmaRoot.appendingPathComponent("DesktopProfile")

        var searchRoots: [URL] = []
        var isRootDir: ObjCBool = false
        if fm.fileExists(atPath: figmaRoot.path, isDirectory: &isRootDir), isRootDir.boolValue {
            searchRoots.append(figmaRoot)
        }

        if let entries = try? fm.contentsOfDirectory(
            at: profileRoot,
            includingPropertiesForKeys: [.isDirectoryKey],
            options: [.skipsHiddenFiles]
        ) {
            for entry in entries {
                let isDir = (try? entry.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) ?? false
                if isDir {
                    searchRoots.append(entry)
                }
            }
        }

        let cacheSubpaths = [
            "Cache",
            "Code Cache",
            "Service Worker/CacheStorage",
            "Service Worker/ScriptCache",
        ]

        var cleared = 0
        var failed: [String] = []

        for root in searchRoots {
            for sub in cacheSubpaths {
                let target = root.appendingPathComponent(sub)
                var isDir: ObjCBool = false
                guard fm.fileExists(atPath: target.path, isDirectory: &isDir), isDir.boolValue else {
                    continue
                }
                do {
                    try fm.removeItem(at: target)
                    try fm.createDirectory(at: target, withIntermediateDirectories: true)
                    cleared += 1
                } catch {
                    failed.append("\(target.path): \(error.localizedDescription)")
                }
            }
        }

        return ClearResult(clearedCount: cleared, failedMessages: failed)
    }
}
