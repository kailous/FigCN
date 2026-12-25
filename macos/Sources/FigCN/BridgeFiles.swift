import Foundation

enum BridgeFiles {
    static let required = ["code.js", "ui.html", "manifest.json"]
    static let icons = ["icon.png", "icon.svg"]

    static func read(_ dir: URL) -> [String: Data] {
        var files: [String: Data] = [:]
        for name in required + icons {
            files[name] = try? Data(contentsOf: dir.appendingPathComponent(name))
        }
        return files
    }

    static func valid(_ files: [String: Data]) -> Bool {
        required.allSatisfy { name in
            guard let data = files[name] else { return false }
            return validFile(name, data)
        }
    }

    static func validFile(_ name: String, _ data: Data) -> Bool {
        switch name {
        case "manifest.json":
            guard let manifest = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return false }
            return manifest["main"] as? String == "code.js" && manifest["ui"] as? String == "ui.html"
                && manifest["name"] as? String == "FigCN Bridge"
        case "code.js":
            guard let js = String(data: data, encoding: .utf8) else { return false }
            return js.contains("figma.showUI") && js.contains("figma.ui.onmessage")
        case "ui.html":
            guard let html = String(data: data, encoding: .utf8) else { return false }
            return html.contains("<script") && html.contains("</html>")
        case "icon.png": return data.starts(with: [137, 80, 78, 71, 13, 10, 26, 10])
        case "icon.svg": return String(data: data, encoding: .utf8)?.contains("<svg") == true
        default: return false
        }
    }

    struct DownloadError: LocalizedError {
        let details: String
        var errorDescription: String? { details }
    }

    @MainActor
    static func download(session: URLSession = .shared, log: (String) -> Void) async throws -> [String: Data] {
        var files: [String: Data] = [:]
        for name in required + icons {
            let sources = [
                ("GitHub Raw", "https://raw.githubusercontent.com/kailous/FigCN/main/plugin-bridge/\(name)"),
                ("GitHub API", "https://api.github.com/repos/kailous/FigCN/contents/plugin-bridge/\(name)?ref=main")
            ]
            for (index, source) in sources.enumerated() {
                var req = URLRequest(url: URL(string: source.1)!, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 15)
                req.setValue("FigCN-Updater", forHTTPHeaderField: "User-Agent")
                if index == 1 { req.setValue("application/vnd.github.raw+json", forHTTPHeaderField: "Accept") }
                do {
                    let (data, response) = try await session.data(for: req)
                    guard let http = response as? HTTPURLResponse, http.statusCode == 200 else {
                        throw DownloadError(details: (response as? HTTPURLResponse).map { "HTTP \($0.statusCode)" } ?? "响应异常")
                    }
                    guard validFile(name, data) else {
                        throw DownloadError(details: data.isEmpty ? "空文件" : "内容校验失败")
                    }
                    files[name] = data
                    if index == 1 { log("\(name) 已通过 GitHub API 下载并校验") }
                    break
                } catch {
                    try Task.checkCancellation()
                    let detail = "\(name) · \(source.0) · \(error.localizedDescription)"
                    if index == 0 { log("\(detail)，正在重试") }
                    else if required.contains(name) { throw DownloadError(details: detail) }
                    else { log("跳过可选图标 \(detail)") }
                }
            }
        }
        return files
    }

    // Validate one complete source before writing. Publish the manifest last.
    static func install(_ files: [String: Data], to dir: URL) throws {
        guard valid(files) else { throw CocoaError(.fileReadCorruptFile) }
        let fm = FileManager.default
        try fm.createDirectory(at: dir, withIntermediateDirectories: true)
        let previous = read(dir)
        var changed: [String] = []
        do {
            for name in required where previous[name] != files[name] {
                let url = dir.appendingPathComponent(name)
                if previous[name] == nil && fm.fileExists(atPath: url.path) {
                    throw CocoaError(.fileReadNoPermission)
                }
                try files[name]!.write(to: url, options: .atomic)
                changed.append(name)
            }
            let installed = read(dir)
            guard required.allSatisfy({ installed[$0] == files[$0] }) else {
                throw CocoaError(.fileReadCorruptFile)
            }
        } catch {
            for name in changed.reversed() {
                let url = dir.appendingPathComponent(name)
                if let old = previous[name] { try old.write(to: url, options: .atomic) }
                else { try fm.removeItem(at: url) }
            }
            throw error
        }
        for name in icons where files[name] != previous[name] {
            try? files[name]?.write(to: dir.appendingPathComponent(name), options: .atomic)
        }
    }
}
