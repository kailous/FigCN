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
        let baseDir = FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/Application Support/Figma/DesktopProfile")

        guard let entries = try? FileManager.default.contentsOfDirectory(
            at: baseDir,
            includingPropertiesForKeys: [.isDirectoryKey],
            options: [.skipsHiddenFiles]
        ) else {
            return ClearResult(clearedCount: 0, failedMessages: [])
        }

        var cleared = 0
        var failed: [String] = []

        for entry in entries {
            let isDir = (try? entry.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) ?? false
            guard isDir else { continue }

            let cacheDir = entry.appendingPathComponent("Cache")
            var isCacheDir: ObjCBool = false
            guard FileManager.default.fileExists(atPath: cacheDir.path, isDirectory: &isCacheDir),
                  isCacheDir.boolValue else {
                continue
            }

            do {
                try FileManager.default.removeItem(at: cacheDir)
                try FileManager.default.createDirectory(at: cacheDir, withIntermediateDirectories: true)
                cleared += 1
            } catch {
                failed.append("\(cacheDir.path): \(error.localizedDescription)")
            }
        }

        return ClearResult(clearedCount: cleared, failedMessages: failed)
    }
}
