import ProxyPolicy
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
    var proxyMode: ProxyMode = .automatic
    var proxyGuardEnabled = false
    var upstreamAutomatic = false
    var upstreamEnabled: Bool = false
    var upstream: String = ""
    var fastDirectEnabled: Bool = true
    var launchAtLogin: Bool = false
    var enhancePluginSearch: Bool = true
    var enhanceFontPicker: Bool = false
    var enhanceUi3Toolbar: Bool = false
    var enhancePluginSidebar: Bool = true
    var mcpEnabled: Bool = false
    var mcpPort: Int = 18456

    enum CodingKeys: String, CodingKey {
        case proxyMode, upstreamAutomatic, proxyGuardEnabled, listenHost, port, upstreamEnabled, upstream, fastDirectEnabled, launchAtLogin
        case enhancePluginSearch, enhanceFontPicker, enhanceUi3Toolbar, enhancePluginSidebar
        case mcpEnabled, mcpPort
    }

    init(
        listenHost: String = "127.0.0.1",
        port: Int = 8080,
        upstreamEnabled: Bool = false,
        upstream: String = "",
        fastDirectEnabled: Bool = true,
        launchAtLogin: Bool = false,
        enhancePluginSearch: Bool = true,
        enhanceFontPicker: Bool = false,
        enhanceUi3Toolbar: Bool = false,
        enhancePluginSidebar: Bool = true,
        mcpEnabled: Bool = false,
        mcpPort: Int = 18456
    ) {
        self.listenHost = listenHost
        self.port = port
        self.upstreamEnabled = upstreamEnabled
        self.upstream = upstream
        self.fastDirectEnabled = fastDirectEnabled
        self.launchAtLogin = launchAtLogin
        self.enhancePluginSearch = enhancePluginSearch
        self.enhanceFontPicker = enhanceFontPicker
        self.enhanceUi3Toolbar = enhanceUi3Toolbar
        self.enhancePluginSidebar = enhancePluginSidebar
        self.mcpEnabled = mcpEnabled
        self.mcpPort = mcpPort
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        listenHost = try c.decodeIfPresent(String.self, forKey: .listenHost) ?? "127.0.0.1"
        port = try c.decodeIfPresent(Int.self, forKey: .port) ?? 8080
        proxyGuardEnabled = try c.decodeIfPresent(Bool.self, forKey: .proxyGuardEnabled) ?? false
        upstreamAutomatic = try c.decodeIfPresent(Bool.self, forKey: .upstreamAutomatic) ?? false
        upstreamEnabled = try c.decodeIfPresent(Bool.self, forKey: .upstreamEnabled) ?? false
        upstream = try c.decodeIfPresent(String.self, forKey: .upstream) ?? ""
        proxyMode = try c.decodeIfPresent(ProxyMode.self, forKey: .proxyMode)
            ?? ProxyMode.migrate(enabled: upstreamEnabled, discovered: upstreamAutomatic, address: upstream)
        fastDirectEnabled = try c.decodeIfPresent(Bool.self, forKey: .fastDirectEnabled) ?? true
        launchAtLogin = try c.decodeIfPresent(Bool.self, forKey: .launchAtLogin) ?? false
        enhancePluginSearch = try c.decodeIfPresent(Bool.self, forKey: .enhancePluginSearch) ?? true
        enhanceFontPicker = try c.decodeIfPresent(Bool.self, forKey: .enhanceFontPicker) ?? false
        enhanceUi3Toolbar = try c.decodeIfPresent(Bool.self, forKey: .enhanceUi3Toolbar) ?? false
        enhancePluginSidebar = try c.decodeIfPresent(Bool.self, forKey: .enhancePluginSidebar) ?? true
        mcpEnabled = try c.decodeIfPresent(Bool.self, forKey: .mcpEnabled) ?? false
        mcpPort = try c.decodeIfPresent(Int.self, forKey: .mcpPort) ?? 18456
    }
}

enum McpClientPreset: String, CaseIterable, Identifiable {
    case aiPrompt = "通用提示词"
    case deepseekCursor = "DeepSeek/Cursor"
    case cherryStudio = "Cherry Studio"
    case trae = "Trae/通义灵码"
    case doubao = "豆包"

    var id: String { rawValue }

    var isPrompt: Bool { self == .aiPrompt || self == .doubao }

    var transportBadge: String {
        switch self {
        case .doubao: return "粘贴到豆包的本地工作模式，验证 Figma 连接，无需安装连接器。"
        case .aiPrompt: return "直接发给任意 AI Agent，让它自动帮你完成 MCP 接入"
        case .deepseekCursor: return "Streamable HTTP · 适配 DeepSeek Harness / Cursor / Claude / Antigravity"
        case .cherryStudio, .trae: return "HTTP + SSE · 适配 Cherry Studio / Trae / 通义灵码 / Cline"
        }
    }

    private static func bundledPrompt(_ name: String) -> String? {
        let bundle = Bundle.main.bundleURL.pathExtension == "app" ? Bundle.main : Bundle.module
        guard let url = bundle.url(forResource: name, withExtension: "md"),
              let text = try? String(contentsOf: url, encoding: .utf8),
              !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        return text
    }

    private static let promptTemplate = bundledPrompt("AISetup")
        ?? "请帮我接入本地 FigCN MCP 服务 figcn（Streamable HTTP http://127.0.0.1:{{port}}/mcp），并调用 figma_get_status 验证连接。"
    private static let doubaoTemplate = bundledPrompt("Doubao")

    func configSnippet(port: Int, template: String? = nil) -> String? {
        switch self {
        case .doubao:
            return Self.doubaoTemplate?.replacingOccurrences(of: "{{port}}", with: String(port))
        case .aiPrompt:
            let dir = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".figcn/plugin-bridge")
            return (template ?? Self.promptTemplate)
                .replacingOccurrences(of: "{{port}}", with: String(port))
                .replacingOccurrences(of: "{{svg}}", with: dir.appendingPathComponent("icon.svg").path)
                .replacingOccurrences(of: "{{png}}", with: dir.appendingPathComponent("icon.png").path)
        case .deepseekCursor:
            return """
            {
              "mcpServers": {
                "figcn": {
                  "type": "streamable-http",
                  "url": "http://127.0.0.1:\(port)/mcp"
                }
              }
            }
            """
        case .cherryStudio:
            return """
            {
              "mcpServers": {
                "figcn": {
                  "type": "sse",
                  "url": "http://127.0.0.1:\(port)/sse"
                }
              }
            }
            """
        case .trae:
            return """
            {
              "mcpServers": {
                "figcn": {
                  "url": "http://127.0.0.1:\(port)/sse"
                }
              }
            }
            """
        }
    }
}

struct McpHealthBridgeInfo: Codable {
    let fileName: String?
    let pageName: String?
    let selectionCount: Int?
    let readOnly: Bool?
}

struct McpHealthResponse: Codable {
    let server: String
    let ok: Bool
    let versionStatus: String?
    let bridgeConnected: Bool
    let bridgeClients: Int?
    let bridgeInfo: McpHealthBridgeInfo?
}

struct DetectResult: Codable {
    let upstream: String
    let source: String
    let client_name: String?
    let skipped_self: Bool
    let error: String?
}

struct DomainSpeedEntry: Codable, Equatable {
    let best_ip: String
    let direct_latency_ms: Int?
    let upstream_latency_ms: Int?
    let latency_ms: Int
    let route: String?
    let candidates: [String]
    let tested_count: Int
}

struct FastIpCacheFile: Codable {
    let updated_at: UInt64
    let upstream: String?
    let domains: [String: DomainSpeedEntry]
}

struct SpeedtestSummary: Codable {
    let ok: Bool
    let cache_path: String
    let updated_at: UInt64
    let upstream: String?
    let domains: [String: DomainSpeedEntry]
    let optimized_count: Int
    let direct_count: Int
    let upstream_count: Int
    let total_domains: Int
    let elapsed_ms: Int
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
