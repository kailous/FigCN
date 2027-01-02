import XCTest
@testable import ProxyPolicy

final class ProxyPolicyTests: XCTestCase {
    let owner = Endpoint(host: "127.0.0.1", port: 8080)

    func snapshot(_ http: Int, _ https: Int, pac: Bool = false) throws -> NetworkServiceBackup {
        try NetworkServiceBackup { flag in
            if flag == "-getautoproxyurl" {
                return "URL: https://example.invalid/pac\nEnabled: \(pac ? "Yes" : "No")\n"
            }
            return "Enabled: Yes\nServer: 127.0.0.1\nPort: \(flag == "-getwebproxy" ? http : https)\n"
        }
    }

    func testLatestRouteSurvivesStop() throws {
        let original = try snapshot(7890, 7890)
        let active = try snapshot(8080, 8080)
        let updated = try snapshot(9001, 9001).merging(original: original, owned: owner)
        let commands = updated.restoreCommands(service: "Wi-Fi", current: active, owned: owner)
        XCTAssertEqual([commands[0].last, commands[2].last], ["9001", "9001"])
        let disabled = try NetworkServiceBackup { _ in "Enabled: No" }
        let direct = disabled.merging(original: updated, owned: owner)
        XCTAssertEqual(direct.restoreCommands(service: "Wi-Fi", current: active, owned: owner).map { $0.last }, ["off", "off"])
        XCTAssertTrue(updated.restoreCommands(service: "Wi-Fi", current: disabled, owned: owner).isEmpty)
    }

    func testRestore() throws {
        let original = try snapshot(7890, 7890, pac: true)
        func commands(_ http: Int, _ https: Int) throws -> [[String]] {
            original.restoreCommands(service: "Wi-Fi", current: try snapshot(http, https), owned: owner)
        }
        XCTAssertEqual(try commands(8080, 8080).last, ["-setautoproxystate", "Wi-Fi", "on"])
        XCTAssertEqual(try commands(8080, 9001).map { $0[0] }, ["-setwebproxy", "-setwebproxystate"])
        XCTAssertTrue(try commands(9001, 9001).isEmpty)
        let updated = try snapshot(8080, 9001).merging(original: original, owned: owner)
        let result = updated.restoreCommands(service: "Wi-Fi", current: try snapshot(8080, 8080), owned: owner)
        XCTAssertEqual(result[0].last, "7890")
        XCTAssertEqual(result[2].last, "9001")
        XCTAssertThrowsError(try NetworkServiceBackup { _ in "" })
    }
}
