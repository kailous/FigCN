// Run on both architectures with UpdateChecker.swift and BridgeFiles.swift.
import Foundation

private final class Fixture: URLProtocol {
    static var github = false
    static var response = Data()

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        let url = request.url!
        let fail = Self.github && url.host != "api.github.com"
        let result = HTTPURLResponse(url: url, statusCode: fail ? 503 : 200, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: result, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Self.response)
        client?.urlProtocolDidFinishLoading(self)
    }
}

@main struct UpdateArchitecture {
    static func main() async throws {
        precondition(URLProtocol.registerClass(Fixture.self))
        let arm = "FigCN-mac-arm64.zip", intel = "FigCN-mac-x86_64.zip"
        #if arch(x86_64)
        let target = intel, other = arm
        #else
        let target = arm, other = intel
        #endif
        func url(_ file: String) -> String { "https://example.invalid/" + file }
        for github in [false, true] {
            Fixture.github = github
            for names in [[arm, intel], [intel, arm], [other], []] {
                var payload = [String: Any]()
                if github {
                    payload["tag_name"] = "v4.2.6"
                    payload["assets"] = names.map { ["name": $0, "browser_download_url": url($0)] }
                } else {
                    payload["version"] = "4.2.6"
                    if names.contains(arm) { payload["mac_arm64_url"] = url(arm) }
                    if names.contains(intel) { payload["mac_x86_64_url"] = url(intel) }
                }
                Fixture.response = try JSONSerialization.data(withJSONObject: payload)
                let update = try await UpdateChecker.checkLatest(currentVersion: "4.2.5")
                precondition(update?.version == "4.2.6")
                precondition(update?.packageURL?.lastPathComponent == (names.contains(target) ? target : nil))
                let current = try await UpdateChecker.checkLatest(currentVersion: "4.2.6")
                precondition(current == nil)
            }
        }
        print("Manifest and GitHub package selection passed for " + target)
    }
}
