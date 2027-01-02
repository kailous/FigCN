import XCTest
@testable import ProxyPolicy

final class SmartProxyTests: XCTestCase {
    func testFollowOnlyActiveSystemRoute() throws {
        let disabled: [String:Any] = ["HTTPEnable":0, "HTTPProxy":"127.0.0.1", "HTTPPort":7890]
        XCTAssertEqual(try SystemProxySnapshot(disabled).route(port:8080), "")
        var active = disabled
        active["HTTPEnable"] = 1
        XCTAssertEqual(try SystemProxySnapshot(active).route(port:8080), "http://127.0.0.1:7890")
        XCTAssertThrowsError(try SystemProxySnapshot(active).route(port:7890))
        active["HTTPSEnable"] = 1
        active["HTTPSProxy"] = "127.0.0.1"
        active["HTTPSPort"] = 7891
        XCTAssertThrowsError(try SystemProxySnapshot(active).route(port:8080))
        active["HTTPSPort"] = 7890
        XCTAssertTrue(SystemProxySnapshot(active).isPointingTo(host:"127.0.0.1",port:7890))
        active["ProxyAutoConfigEnable"] = 1
        XCTAssertThrowsError(try SystemProxySnapshot(active).route(port:8080))
        XCTAssertThrowsError(try SystemProxySnapshot(nil).route(port:8080))
        XCTAssertThrowsError(try SystemProxySnapshot(["HTTPEnable":1]).route(port:8080))
        XCTAssertEqual(try SystemProxySnapshot(["SOCKSEnable":1,"SOCKSProxy":"::1","SOCKSPort":1080]).route(port:8080), "socks5://[::1]:1080")
    }

    func testRecheckIsBounded() {
        var failures = UpstreamFailures()
        XCTAssertNil(failures.observe("隧道透传失败", at: 0))
        let message = "连接 HTTP 上游 127.0.0.1:12345 失败"
        let results = (0..<54).compactMap { failures.observe(message, at: Double($0) / 100) }
        XCTAssertEqual(results.filter { $0.log }.count, 1)
        XCTAssertEqual(results.filter { $0.check }.count, 1)
        XCTAssertEqual(failures.observe(message, at: 11)?.suppressed, 53)
        XCTAssertEqual(failures.observe(message, at: 12)?.check, false)
        XCTAssertEqual(failures.observe(message, at: 13)?.check, false)
    }

    func testPolicy() {
        XCTAssertEqual(ProxyMode.migrate(enabled:false, discovered:false, address:""), .automatic)
        XCTAssertEqual(ProxyMode.migrate(enabled:true, discovered:false, address:"http://localhost:8181"), .manual)
        XCTAssertEqual(ProxyMode.migrate(enabled:false, discovered:true, address:"saved"), .direct)
        var limit = ProxyConflictWindow()
        XCTAssertTrue(limit.allowRecovery(at:0))
        XCTAssertTrue(limit.allowRecovery(at:11))
        XCTAssertFalse(limit.allowRecovery(at:55))
        XCTAssertTrue(limit.allowRecovery(at:72))
    }
}

extension SmartProxyTests {
    func testOnlyRouteOwnersCountAsTunnels() throws {
        let owners: [String: Set<String>] = ["10.1.0.8": ["utun4"], "10.1.0.2": ["utun2", "en0"],
                                               "192.168.0.1": ["en0"], "2001:db8::1": ["ppp0"]]
        func route(_ ips: String...) -> NetworkRoute {
            NetworkRoute.classify(sources: ips, interfaces: owners, client: "Surge")
        }
        XCTAssertTrue(route("10.1.0.8").tunnel)
        XCTAssertTrue(route("192.168.0.1", "2001:db8::1").tunnel)
        XCTAssertFalse(route("192.168.0.1").tunnel)
        XCTAssertFalse(route("10.1.0.2").tunnel)
        XCTAssertFalse(route("10.1.0.9").tunnel)
        XCTAssertTrue(route("10.1.0.8").label(proxy: false).contains("TUN"))
        XCTAssertTrue(route("10.1.0.8").label(proxy: true).contains("Surge"))
        XCTAssertTrue(route("10.1.0.8").label(proxy: true).contains("系统隧道"))
        XCTAssertThrowsError(try NetworkRoute.decode("bad"))
        XCTAssertEqual(try NetworkRoute.decode(#"{"sources":[],"client":null}"#).label(proxy: true), "网络正常 · 已连接本机代理")
    }
}

extension SmartProxyTests {
    func testOnlyTwoConfirmedRecoveriesTriggerReminder() {
        var window = ProxyConflictWindow()
        XCTAssertFalse(window.confirmedRecovery(at: 0))
        XCTAssertTrue(window.allowRecovery(at: 1))
        XCTAssertFalse(window.confirmedRecovery(at: 2))
        XCTAssertFalse(window.confirmedRecovery(at: 3))
        XCTAssertTrue(window.allowRecovery(at: 4))
        XCTAssertTrue(window.confirmedRecovery(at: 5))
        XCTAssertFalse(window.confirmedRecovery(at: 6))
        XCTAssertFalse(window.allowRecovery(at: 10))
        XCTAssertFalse(window.confirmedRecovery(at: 11))
        XCTAssertTrue(window.allowRecovery(at: 70))
        XCTAssertFalse(window.confirmedRecovery(at: 71))
        window = ProxyConflictWindow()
        XCTAssertTrue(window.allowRecovery(at: 80))
        XCTAssertTrue(window.allowRecovery(at: 85))
        XCTAssertFalse(window.confirmedRecovery(at: 86))
    }
}
