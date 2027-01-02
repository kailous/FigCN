import Darwin
import Foundation

// Keep local addresses in the one-shot probe. Only a category and known client
// name survive the check, never an IP or the name of a VPN connection.
package struct NetworkRoute: Equatable, Sendable {
    package let tunnel: Bool
    package let client: String?

    private struct Report: Decodable {
        let sources: [String]
        let client: String?
    }

    package static func decode(_ raw: String) throws -> Self {
        let report = try JSONDecoder().decode(Report.self, from: Data(raw.utf8))
        return classify(sources: report.sources, interfaces: interfaces(), client: report.client)
    }

    static func classify(sources: [String], interfaces: [String: Set<String>], client: String?) -> Self {
        let tunnel = sources.contains { address in
            guard let owners = interfaces[address], !owners.isEmpty else { return false }
            return owners.allSatisfy { name in
                ["utun", "tun", "tap", "ppp", "ipsec", "wg"].contains { prefix in
                    name.hasPrefix(prefix) && Int(name.dropFirst(prefix.count)) != nil
                }
            }
        }
        return Self(tunnel: tunnel, client: client)
    }

    private static func interfaces() -> [String: Set<String>] {
        var list: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&list) == 0, let first = list else { return [:] }
        defer { freeifaddrs(first) }
        var result: [String: Set<String>] = [:]
        for item in sequence(first: first, next: { $0.pointee.ifa_next }) {
            let entry = item.pointee
            guard entry.ifa_flags & UInt32(IFF_UP) != 0, let address = entry.ifa_addr,
                  [AF_INET, AF_INET6].contains(Int32(address.pointee.sa_family)) else { continue }
            var host = [CChar](repeating: 0, count: Int(NI_MAXHOST))
            guard getnameinfo(address, socklen_t(address.pointee.sa_len), &host,
                              socklen_t(host.count), nil, 0, NI_NUMERICHOST) == 0 else { continue }
            result[String(cString: host), default: []].insert(String(cString: entry.ifa_name))
        }
        return result
    }

    package func label(proxy: Bool) -> String {
        if proxy {
            let name = client.map { " " + $0 } ?? "本机代理"
            return tunnel ? "已连接\(name) · 系统隧道已启用" : "网络正常 · 已连接\(name)"
        }
        return tunnel ? "网络正常 · 已沿用 TUN / VPN" : "网络正常 · 使用系统网络"
    }
}
