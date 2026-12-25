import Foundation

private final class BridgeMock: URLProtocol {
    static var failBoth = false
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        let url = request.url!
        let api = url.host == "api.github.com"
        if api {
            precondition(request.value(forHTTPHeaderField: "Accept") == "application/vnd.github.raw+json")
        }
        let name = url.lastPathComponent
        let failed = name == "manifest.json" && (!api || Self.failBoth)
        let status = failed ? 503 : 200
        let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        let invalid = failed || (!api && name == "code.js")
        let bytes = invalid ? Data("<html>error</html>".utf8) : try! Data(contentsOf: URL(fileURLWithPath: "plugin-bridge/" + name))
        client?.urlProtocol(self, didLoad: bytes)
        client?.urlProtocolDidFinishLoading(self)
    }
}

@main struct BridgeDownloadTest {
    @MainActor static func main() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [BridgeMock.self]
        let session = URLSession(configuration: config)
        var messages: [String] = []
        let files = try await BridgeFiles.download(session: session) { messages.append($0) }
        precondition(files == BridgeFiles.read(URL(fileURLWithPath: "plugin-bridge")))
        precondition(messages.contains { $0.contains("manifest.json") && $0.contains("HTTP 503") })
        precondition(messages.contains { $0.contains("code.js") && $0.contains("内容校验失败") })
        BridgeMock.failBoth = true
        do {
            _ = try await BridgeFiles.download(session: session) { _ in }
            fatalError("Missing manifest accepted")
        } catch {
            precondition(error.localizedDescription.contains("manifest.json") && error.localizedDescription.contains("HTTP 503"))
        }
        print("Bridge download fallback passed")
    }
}
