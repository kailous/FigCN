import AppKit
import Foundation

struct UpdateInfo: Equatable, Sendable {
    let version: String
    let downloadURL: URL
    let packageURL: URL?
    let notes: String?
}

enum UpdateChecker {
    private static let manifestURL = URL(string: "https://figcn.rainforest.org.cn/version.json")!
    private static let githubLatestURL = URL(string: "https://api.github.com/repos/kailous/FigCN/releases/latest")!
    private static let fallbackDownloadURL = URL(string: "https://figcn.rainforest.org.cn/")!

    private struct ManifestPayload: Decodable {
        let version: String
        let download_url: String?
        let release_url: String?
        let mac_arm64_url: String?
        let mac_x86_64_url: String?
        let notes: String?
    }

    private struct GitHubAsset: Decodable {
        let name: String
        let browser_download_url: String
    }

    private struct GitHubReleasePayload: Decodable {
        let tag_name: String
        let html_url: String?
        let body: String?
        let assets: [GitHubAsset]?
    }

    #if arch(x86_64)
    private static let assetName = "FigCN-mac-x86_64.zip"
    #else
    private static let assetName = "FigCN-mac-arm64.zip"
    #endif

    private static func matchingPackage(_ value: String?) -> URL? {
        guard let value, let url = URL(string: value), url.scheme == "https",
              url.lastPathComponent == assetName else { return nil }
        return url
    }

    static func checkLatest(currentVersion: String) async throws -> UpdateInfo? {
        let remote: UpdateInfo
        if let manifestInfo = try? await fetchFromManifest() {
            remote = manifestInfo
        } else {
            remote = try await fetchFromGitHub()
        }

        if isNewer(remote.version, than: currentVersion) {
            return remote
        }
        return nil
    }

    private static func fetchFromManifest() async throws -> UpdateInfo {
        var req = URLRequest(url: manifestURL, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 8)
        req.setValue("FigCN-macOS", forHTTPHeaderField: "User-Agent")
        let (data, resp) = try await URLSession.shared.data(for: req)
        guard let http = resp as? HTTPURLResponse, (200...299).contains(http.statusCode) else {
            throw URLError(.badServerResponse)
        }
        let payload = try JSONDecoder().decode(ManifestPayload.self, from: data)
        let ver = normalizeVersion(payload.version)
        guard !ver.isEmpty else { throw URLError(.cannotParseResponse) }
        let pageURL = payload.download_url.flatMap(URL.init(string:))
            ?? payload.release_url.flatMap(URL.init(string:))
            ?? fallbackDownloadURL
        #if arch(x86_64)
        let pkgURL = matchingPackage(payload.mac_x86_64_url)
        #else
        let pkgURL = matchingPackage(payload.mac_arm64_url)
        #endif
        let notes = payload.notes?.trimmingCharacters(in: .whitespacesAndNewlines)
        return UpdateInfo(
            version: ver,
            downloadURL: pageURL,
            packageURL: pkgURL,
            notes: notes?.isEmpty == true ? nil : notes
        )
    }

    private static func fetchFromGitHub() async throws -> UpdateInfo {
        var req = URLRequest(url: githubLatestURL, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 8)
        req.setValue("FigCN-macOS", forHTTPHeaderField: "User-Agent")
        req.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
        let (data, resp) = try await URLSession.shared.data(for: req)
        guard let http = resp as? HTTPURLResponse, (200...299).contains(http.statusCode) else {
            throw URLError(.badServerResponse)
        }
        let payload = try JSONDecoder().decode(GitHubReleasePayload.self, from: data)
        let ver = normalizeVersion(payload.tag_name)
        guard !ver.isEmpty else { throw URLError(.cannotParseResponse) }
        let pageURL = payload.html_url.flatMap(URL.init(string:)) ?? fallbackDownloadURL
        let pkgURL = payload.assets?
            .first(where: { $0.name == assetName })
            .flatMap { matchingPackage($0.browser_download_url) }
        let firstLine = payload.body?
            .split(separator: "\n")
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .first(where: { !$0.isEmpty && !$0.hasPrefix("#") })
        return UpdateInfo(version: ver, downloadURL: pageURL, packageURL: pkgURL, notes: firstLine)
    }

    /// 下载新版 zip、解压并校验 FigCN.app，返回解压后的临时目录与新 .app 路径
    static func downloadAndPrepareUpdate(
        packageURL: URL,
        onStatus: @escaping @Sendable (String) -> Void
    ) async throws -> (tempDir: URL, newAppURL: URL) {
        let fm = FileManager.default
        let tempDir = fm.temporaryDirectory.appendingPathComponent("figcn-update-\(UUID().uuidString)")
        let extractDir = tempDir.appendingPathComponent("extracted")
        try fm.createDirectory(at: extractDir, withIntermediateDirectories: true)

        do {
            onStatus("正在下载更新包…")
            var req = URLRequest(url: packageURL, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 120)
            req.setValue("FigCN-macOS", forHTTPHeaderField: "User-Agent")
            let (downloadedFile, resp) = try await URLSession.shared.download(for: req)
            guard let http = resp as? HTTPURLResponse, (200...299).contains(http.statusCode) else {
                let code = (resp as? HTTPURLResponse)?.statusCode ?? -1
                throw NSError(
                    domain: "FigCN.Update",
                    code: code,
                    userInfo: [NSLocalizedDescriptionKey: "下载失败（HTTP \(code)）"]
                )
            }

            let zipURL = tempDir.appendingPathComponent("FigCN-update.zip")
            if fm.fileExists(atPath: zipURL.path) {
                try fm.removeItem(at: zipURL)
            }
            try fm.moveItem(at: downloadedFile, to: zipURL)

            onStatus("正在解压并校验安装包…")
            try runSync("/usr/bin/ditto", ["-xk", zipURL.path, extractDir.path])

            guard let newAppURL = findAppBundle(in: extractDir) else {
                throw NSError(
                    domain: "FigCN.Update",
                    code: 404,
                    userInfo: [NSLocalizedDescriptionKey: "更新包中未找到 FigCN.app"]
                )
            }

            let mainBin = newAppURL.appendingPathComponent("Contents/MacOS/FigCN")
            let coreBin = newAppURL.appendingPathComponent("Contents/MacOS/figcn-core")
            let resources = newAppURL.appendingPathComponent("Contents/Resources")
            let bridge = resources.appendingPathComponent("plugin-bridge")
            guard fm.isExecutableFile(atPath: mainBin.path), fm.isExecutableFile(atPath: coreBin.path),
                  fm.isExecutableFile(atPath: resources.appendingPathComponent("figcn-proxy-helper").path),
                  BridgeFiles.valid(BridgeFiles.read(bridge)) else {
                throw NSError(
                    domain: "FigCN.Update",
                    code: 422,
                    userInfo: [NSLocalizedDescriptionKey: "更新包完整性校验失败"]
                )
            }

            // 移除隔离属性，避免首次重启被 Gatekeeper 拦截
            let _ = try? runSync("/usr/bin/xattr", ["-dr", "com.apple.quarantine", newAppURL.path])

            return (tempDir, newAppURL)
        } catch {
            try? fm.removeItem(at: tempDir)
            throw error
        }
    }

    /// 启动独立替换脚本：等待当前进程退出 -> 原子替换当前 .app -> 自动重启新版
    static func launchReplacementScript(newAppURL: URL, tempDir: URL) throws {
        let targetAppPath = Bundle.main.bundlePath
        guard targetAppPath.hasSuffix(".app") else {
            throw NSError(
                domain: "FigCN.Update",
                code: 400,
                userInfo: [NSLocalizedDescriptionKey: "当前非 .app 打包运行，无法自动替换"]
            )
        }

        let parentDir = (targetAppPath as NSString).deletingLastPathComponent
        let isWritable = FileManager.default.isWritableFile(atPath: targetAppPath)
            && FileManager.default.isWritableFile(atPath: parentDir)
        let pid = ProcessInfo.processInfo.processIdentifier

        let backup = targetAppPath + ".bak"
        guard !FileManager.default.fileExists(atPath: backup) else {
            throw NSError(domain: "FigCN.Update", code: 409, userInfo: [
                NSLocalizedDescriptionKey: "检测到上次更新备份，请先核对并移出 \(backup)"
            ])
        }
        let replace = replacementCommand(target: targetAppPath, source: newAppURL.path)

        if isWritable {
            let scriptURL = tempDir.appendingPathComponent("apply-update.sh")
            let script = """
            #!/bin/sh
            OLD_PID=\(pid)
            TARGET=\(shellQuote(targetAppPath))
            TMP_DIR=\(shellQuote(tempDir.path))

            while kill -0 "$OLD_PID" 2>/dev/null; do
              sleep 0.2
            done

            if /bin/sh -c \(shellQuote(replace)); then
              /usr/bin/open -n "$TARGET" && rm -rf "$TMP_DIR"
            else
              /usr/bin/open -n "$TARGET"
              /usr/bin/osascript -e 'display alert "FigCN 更新失败" message "请检查磁盘空间并手动下载完整安装包。"'
              exit 1
            fi
            """
            try script.write(to: scriptURL, atomically: true, encoding: .utf8)
            try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: scriptURL.path)

            let proc = Process()
            proc.executableURL = URL(fileURLWithPath: "/bin/sh")
            proc.arguments = [scriptURL.path]
            proc.standardOutput = FileHandle.nullDevice
            proc.standardError = FileHandle.nullDevice
            try proc.run()
        } else {
            // /Applications 等需管理员权限的目录：通过系统授权弹窗完成替换并重启
            let cmd = replace + " && rm -rf \(shellQuote(tempDir.path))"
            let escaped = cmd
                .replacingOccurrences(of: "\\", with: "\\\\")
                .replacingOccurrences(of: "\"", with: "\\\"")
            try runSync("/usr/bin/osascript", ["-e", "do shell script \"\(escaped)\" with administrator privileges"])

            let openProc = Process()
            openProc.executableURL = URL(fileURLWithPath: "/usr/bin/open")
            openProc.arguments = ["-n", targetAppPath]
            try openProc.run()
        }
    }

    // Stage on the destination volume before touching the working installation.
    static func replacementCommand(target: String, source: String) -> String {
        let targetQ = shellQuote(target)
        let backupQ = shellQuote(target + ".bak")
        let stageQ = shellQuote(target + ".stage-" + UUID().uuidString)
        return "test ! -e \(backupQ) && test ! -e \(stageQ) && " +
            "/usr/bin/ditto \(shellQuote(source)) \(stageQ) && " +
            "mv \(targetQ) \(backupQ) && " +
            "if mv \(stageQ) \(targetQ); then rm -rf \(backupQ); " +
            "else mv \(backupQ) \(targetQ); exit 1; fi"
    }

    private static func findAppBundle(in dir: URL) -> URL? {
        let fm = FileManager.default
        let direct = dir.appendingPathComponent("FigCN.app")
        if fm.fileExists(atPath: direct.path) {
            return direct
        }
        guard let items = try? fm.contentsOfDirectory(at: dir, includingPropertiesForKeys: [.isDirectoryKey]) else {
            return nil
        }
        for item in items {
            if item.pathExtension == "app" {
                return item
            }
            let nested = item.appendingPathComponent("FigCN.app")
            if fm.fileExists(atPath: nested.path) {
                return nested
            }
        }
        return nil
    }

    private static func shellQuote(_ s: String) -> String {
        "'" + s.replacingOccurrences(of: "'", with: "'\\''") + "'"
    }

    private static func runSync(_ path: String, _ args: [String]) throws {
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: path)
        proc.arguments = args
        let errPipe = Pipe()
        proc.standardError = errPipe
        try proc.run()
        proc.waitUntilExit()
        if proc.terminationStatus != 0 {
            let err = String(data: errPipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? "执行失败"
            throw NSError(
                domain: "FigCN.Update",
                code: Int(proc.terminationStatus),
                userInfo: [NSLocalizedDescriptionKey: err.trimmingCharacters(in: .whitespacesAndNewlines)]
            )
        }
    }

    static func normalizeVersion(_ raw: String) -> String {
        var s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if s.hasPrefix("v") || s.hasPrefix("V") {
            s.removeFirst()
        }
        return s
    }

    static func isNewer(_ remote: String, than local: String) -> Bool {
        let rParts = parseNumericParts(remote)
        let lParts = parseNumericParts(local)
        let count = max(rParts.count, lParts.count)
        for i in 0..<count {
            let rv = i < rParts.count ? rParts[i] : 0
            let lv = i < lParts.count ? lParts[i] : 0
            if rv != lv {
                return rv > lv
            }
        }
        return false
    }

    private static func parseNumericParts(_ version: String) -> [Int] {
        let clean = normalizeVersion(version).split(separator: "-", maxSplits: 1).first.map(String.init) ?? ""
        return clean.split(separator: ".").map { Int($0) ?? 0 }
    }
}
