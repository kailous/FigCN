import Foundation

package enum ProxyMode: String, Codable {
    case automatic, direct, manual

    package static func migrate(enabled: Bool, discovered: Bool, address: String) -> Self {
        if enabled && !discovered && !address.trimmingCharacters(in: .whitespaces).isEmpty { return .manual }
        if !enabled && !address.isEmpty { return .direct }
        return .automatic
    }
}

package struct SystemProxySnapshot: Equatable, Sendable {
    private let http: String?
    private let https: String?
    private let socks: String?
    private let pac: Bool
    private let readable: Bool

    package init(_ values: [String: Any]?) {
        readable = values != nil
        func endpoint(_ kind: String) -> String? {
            guard values?[kind + "Enable"] as? Int == 1 else { return nil }
            guard let host = values?[kind + "Proxy"] as? String,
                  let port = values?[kind + "Port"] as? Int, (1...65535).contains(port) else { return "invalid" }
            return Self.address(host, port, kind == "SOCKS" ? "socks5" : "http")
        }
        http = endpoint("HTTP")
        https = endpoint("HTTPS")
        socks = endpoint("SOCKS")
        pac = values?["ProxyAutoConfigEnable"] as? Int == 1 || values?["ProxyAutoDiscoveryEnable"] as? Int == 1
    }

    private static func address(_ host: String, _ port: Int, _ scheme: String) -> String {
        let name = host.lowercased()
        let normalized = name == "::1" ? "[::1]" : name
        return "\(scheme)://\(normalized):\(port)"
    }

    package func isPointingTo(host: String, port: Int) -> Bool {
        let own = Self.address(host, port, "http")
        return readable && !pac && http == own && https == own
    }

    // An empty address means the OS has explicitly disabled proxying.
    package func route(port: Int) throws -> String {
        func error(_ message: String) -> NSError {
            NSError(domain: "FigCN", code: 4, userInfo: [NSLocalizedDescriptionKey: message])
        }
        guard readable else { throw error("无法读取系统代理，请重试") }
        guard !pac else { throw error("系统正在使用自动配置，请在设置中手动指定上游") }
        if let http, let https, http != https {
            throw error("HTTP 和 HTTPS 代理不同，请手动指定上游")
        }
        guard let value = https ?? http ?? socks else { return "" }
        guard let url = URL(string: value), let host = url.host,
              ["localhost", "127.0.0.1", "[::1]", "::1"].contains(host), let targetPort = url.port,
              url.user == nil, url.password == nil, url.path.isEmpty, url.query == nil, url.fragment == nil else {
            throw error("仅自动串联本机代理，请在设置中手动指定上游")
        }
        guard targetPort != port else { throw error("系统代理指向 FigCN 端口，请先恢复系统代理或更换端口") }
        return value
    }
}

package struct ProxyConflictWindow {
    private var events: [TimeInterval] = []
    private var pending = false
    private var lastSuccess: TimeInterval?

    // A cancelled probe, manual restore or duplicate callback cannot count.
    package mutating func confirmedRecovery(at time: TimeInterval) -> Bool {
        guard pending else { return false }
        pending = false
        defer { lastSuccess = time }
        return lastSuccess.map { time - $0 < 60 } ?? false
    }

    package init() {}
    package mutating func allowRecovery(at time: TimeInterval) -> Bool {
        events.removeAll { time - $0 >= 60 }
        events.append(time)
        pending = events.count < 3
        return pending
    }
}

package struct UpstreamFailures {
    private var first: TimeInterval?
    private var count = 0
    private var nextCheck: TimeInterval = 0

    package init() {}

    package mutating func observe(_ line: String, at now: TimeInterval) -> (log: Bool, check: Bool, suppressed: Int)? {
        guard line.contains("失败"), ["HTTP", "SOCKS5", "SOCKS4"].contains(where: {
            line.contains("连接 \($0) 上游 ")
        }) else { return nil }
        var suppressed = 0
        if first.map({ now - $0 >= 10 }) ?? true {
            suppressed = max(0, count - 1)
            count = 0
            first = now
        }
        count += 1
        let check = count >= 3 && now >= nextCheck
        if check { nextCheck = now + 30 }
        return (count == 1, check, suppressed)
    }
}
