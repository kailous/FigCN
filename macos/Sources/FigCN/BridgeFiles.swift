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
        guard let data = files["manifest.json"],
              let manifest = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              manifest["main"] as? String == "code.js", manifest["ui"] as? String == "ui.html",
              manifest["name"] as? String == "FigCN Bridge",
              let js = files["code.js"].flatMap({ String(data: $0, encoding: .utf8) }),
              let html = files["ui.html"].flatMap({ String(data: $0, encoding: .utf8) }) else { return false }
        return js.contains("figma.showUI") && js.contains("figma.ui.onmessage")
            && html.contains("<script") && html.contains("</html>")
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
