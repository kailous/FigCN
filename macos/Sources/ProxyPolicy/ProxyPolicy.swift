import Foundation

package struct Endpoint: Codable {
    package let host: String
    package let port: Int
    package init(host: String, port: Int) {
        self.host = host
        self.port = port
    }
}

package struct NetworkServiceBackup: Codable {
    var webOutput: String
    var secOutput: String
    var autoURLOutput: String
    var autoStateOutput: String

    private static func field(_ key: String, in output: String) -> String {
        for line in output.split(separator: "\n") {
            let pair = line.split(separator: ":", maxSplits: 1, omittingEmptySubsequences: false)
            if pair.count == 2 && pair[0].trimmingCharacters(in: .whitespaces) == key {
                return pair[1].trimmingCharacters(in: .whitespacesAndNewlines)
            }
        }
        return ""
    }

    private static func enabled(_ output: String) -> Bool {
        field("Enabled", in: output).lowercased() == "yes"
    }

    private static func owns(_ output: String, _ endpoint: Endpoint) -> Bool {
        enabled(output) && field("Server", in: output).lowercased() == endpoint.host.lowercased()
            && Int(field("Port", in: output)) == endpoint.port
    }

    package init(read: (String) throws -> String) throws {
        webOutput = try read("-getwebproxy")
        secOutput = try read("-getsecurewebproxy")
        autoURLOutput = try read("-getautoproxyurl")
        autoStateOutput = Self.field("Enabled", in: autoURLOutput)
        for output in [webOutput, secOutput, autoURLOutput] {
            guard ["yes", "no"].contains(Self.field("Enabled", in: output).lowercased()) else {
                throw NSError(domain: "FigCN", code: 2, userInfo: [NSLocalizedDescriptionKey: "无法读取完整的系统代理设置"])
            }
        }
    }

    // Preserve a separately changed HTTP or HTTPS endpoint when reclaiming.
    package func merging(original: Self, owned: Endpoint) -> Self {
        var merged = self
        let web = Self.owns(webOutput, owned)
        let sec = Self.owns(secOutput, owned)
        if web { merged.webOutput = original.webOutput }
        if sec { merged.secOutput = original.secOutput }
        if (web || sec) && !Self.enabled(autoURLOutput) &&
            Self.field("URL", in: autoURLOutput) == Self.field("URL", in: original.autoURLOutput) {
            merged.autoURLOutput = original.autoURLOutput
            merged.autoStateOutput = original.autoStateOutput
        }
        return merged
    }

    package func restoreCommands(service: String, current: Self, owned: Endpoint?) -> [[String]] {
        // Backups from earlier versions have no endpoint. Only explicit recovery uses those.
        let web = owned.map { Self.owns(current.webOutput, $0) } ?? true
        let sec = owned.map { Self.owns(current.secOutput, $0) } ?? true
        var commands = [[String]]()
        for (kind, output, restore) in [("webproxy", webOutput, web), ("securewebproxy", secOutput, sec)] where restore {
            let host = Self.field("Server", in: output)
            let port = Self.field("Port", in: output)
            if Self.enabled(output), !host.isEmpty, let p = Int(port), (1...65535).contains(p) {
                commands.append(["-set" + kind, service, host, port])
                commands.append(["-set" + kind + "state", service, "on"])
            } else {
                commands.append(["-set" + kind + "state", service, "off"])
            }
        }
        // FigCN disables PAC but never changes its URL. A changed URL belongs to another tool.
        let url = Self.field("URL", in: autoURLOutput)
        let pac = Self.enabled(autoURLOutput) || (Self.field("Enabled", in: autoURLOutput).isEmpty &&
            autoStateOutput.lowercased().contains("yes"))
        let external = (!web && Self.enabled(current.webOutput)) || (!sec && Self.enabled(current.secOutput))
        if pac && !external && !Self.enabled(current.autoURLOutput) && !url.isEmpty && url != "(null)" &&
            url == Self.field("URL", in: current.autoURLOutput) {
            commands.append(["-setautoproxystate", service, "on"])
        }
        return commands
    }
}

package struct ProxyBackupFile: Codable {
    package var timestamp: TimeInterval
    package var services: [String: NetworkServiceBackup]
    package var owned: Endpoint?

    package init(services: [String: NetworkServiceBackup], owned: Endpoint) {
        self.timestamp = Date().timeIntervalSince1970
        self.services = services
        self.owned = owned
    }
}
