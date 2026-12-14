import Foundation

enum FeedbackTone: Equatable {
    case success
    case info
    case error
}

struct ActionFeedback: Equatable {
    let tone: FeedbackTone
    let message: String
}

enum ProxyPhase: Equatable {
    case idle
    case starting
    case running
    case stopping
    case error(String)

    var label: String {
        switch self {
        case .idle: return "未启动"
        case .starting: return "启动中…"
        case .running: return "运行中"
        case .stopping: return "停止中…"
        case .error(let msg): return "异常: \(msg)"
        }
    }

    var isBusy: Bool {
        switch self {
        case .starting, .stopping: return true
        default: return false
        }
    }
}

struct AppConfig: Codable, Equatable {
    var listenHost: String = "127.0.0.1"
    var port: Int = 8080
    var upstreamEnabled: Bool = false
    var upstream: String = ""
}

struct DetectResult: Codable {
    let upstream: String
    let source: String
    let client_name: String?
    let skipped_self: Bool
    let error: String?
}

struct SystemProxySnapshot {
    var httpEnabled: Bool = false
    var httpHost: String = ""
    var httpPort: Int?
    var httpsEnabled: Bool = false
    var httpsHost: String = ""
    var httpsPort: Int?
    var pacEnabled: Bool = false
    var pacURL: String = ""

    func isPointingTo(host: String, port: Int) -> Bool {
        let hitHTTP = httpEnabled && httpPort == port && LoopbackHelper.isSameHost(httpHost, host)
        let hitHTTPS = httpsEnabled && httpsPort == port && LoopbackHelper.isSameHost(httpsHost, host)
        return hitHTTP || hitHTTPS
    }
}

enum LoopbackHelper {
    static func normalize(_ host: String) -> String {
        switch host.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
        case "localhost", "127.0.0.1", "::1", "[::1]", "0.0.0.0":
            return "127.0.0.1"
        default:
            return host.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        }
    }

    static func isSameHost(_ a: String, _ b: String) -> Bool {
        !a.isEmpty && !b.isEmpty && normalize(a) == normalize(b)
    }

    static func isSameEndpoint(_ h1: String, _ p1: Int, _ h2: String, _ p2: Int) -> Bool {
        p1 == p2 && isSameHost(h1, h2)
    }
}
