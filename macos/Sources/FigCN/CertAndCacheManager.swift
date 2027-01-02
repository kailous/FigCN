import AppKit
import Foundation
import Security

enum CertManager {
    static var defaultCertURL: URL {
        FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent(".figcn/ca/figcn-ca.cer")
    }

    static var isCATrusted: Bool {
        isTrustedRoot(at: defaultCertURL)
    }

    // 只接受系统实际信任的当前根证书，不把待检查的证书设为信任锚。
    static func isTrustedRoot(at url: URL) -> Bool {
        guard let pem = try? String(contentsOf: url, encoding: .utf8) else { return false }
        let lines = pem.split(whereSeparator: { $0.isNewline })
        guard lines.first == "-----BEGIN CERTIFICATE-----",
              lines.last == "-----END CERTIFICATE-----",
              let der = Data(base64Encoded: lines.dropFirst().dropLast().joined()),
              let cert = SecCertificateCreateWithData(nil, der as CFData) else { return false }

        var trust: SecTrust?
        guard SecTrustCreateWithCertificates(cert, SecPolicyCreateBasicX509(), &trust) == errSecSuccess,
              let trust,
              SecTrustSetNetworkFetchAllowed(trust, false) == errSecSuccess,
              SecTrustEvaluateWithError(trust, nil),
              let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate],
              chain.count == 1 else { return false }
        return (SecCertificateCopyData(chain[0]) as Data) == der
    }

    static func installCA(certPath: String) throws -> String {
        // 优先安装到 System 钥匙串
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
}

enum FigmaCacheManager {
    struct ClearResult {
        let clearedCount: Int
        let failedMessages: [String]
    }

    static let defaultRoot = FileManager.default.homeDirectoryForCurrentUser
        .appendingPathComponent("Library/Application Support/Figma")

    private static func cacheDirectories(in figmaRoot: URL) -> [URL] {
        let fm = FileManager.default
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

        return searchRoots.flatMap { root in
            cacheSubpaths.map { root.appendingPathComponent($0) }
        }.filter { target in
            var isDir: ObjCBool = false
            return fm.fileExists(atPath: target.path, isDirectory: &isDir) && isDir.boolValue &&
                target.resolvingSymlinksInPath().path == target.standardizedFileURL.path
        }
    }

    static func hasCache(in root: URL = defaultRoot) -> Bool {
        cacheDirectories(in: root).contains { url in
            FileManager.default.enumerator(at: url, includingPropertiesForKeys: nil,
                options: [.skipsSubdirectoryDescendants, .skipsHiddenFiles])?.nextObject() != nil
        }
    }

    static func clearCache(in root: URL = defaultRoot) -> ClearResult {
        let fm = FileManager.default
        var cleared = 0
        var failed: [String] = []
        for target in cacheDirectories(in: root) {
            do {
                try fm.removeItem(at: target)
                try fm.createDirectory(at: target, withIntermediateDirectories: true)
                cleared += 1
            } catch {
                failed.append("\(target.path): \(error.localizedDescription)")
            }
        }
        return ClearResult(clearedCount: cleared, failedMessages: failed)
    }
}
