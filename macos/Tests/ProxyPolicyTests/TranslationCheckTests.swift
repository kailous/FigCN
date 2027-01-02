import XCTest
import ProxyPolicy

final class TranslationCheckTests: XCTestCase {
    func testTranslationNeedsPageEvidence() {
        var check = TranslationCheck()
        for event in ["online", "ready", "invalid", "zh extra"] {
            check.record("[FigCN] CHECK " + event)
            XCTAssertEqual(check.stage, .waiting)
        }
        check.record("[FigCN] CHECK served")
        XCTAssertEqual(check.stage, .served)
        check.record("[FigCN] CHECK unknown")
        XCTAssertEqual(check.stage, .unknown)
        check.record("[FigCN] CHECK en")
        XCTAssertEqual(check.stage, .english)
        check.record("[FigCN] CHECK zh")
        check.record("[FigCN] CHECK offline")
        check.record("[FigCN] CHECK ready")
        XCTAssertEqual(check.stage, .chinese)
        XCTAssertFalse(check.allowsRepair)
        check.record("[FigCN] CHECK editor")
        XCTAssertEqual(check.stage, .waiting)
    }

    func testRecovery() {
        var check = TranslationCheck()
        check.record("[FigCN] CHECK unavailable")
        XCTAssertFalse(check.allowsRepair)
        check.record("[FigCN] CHECK ready")
        XCTAssertEqual(check.stage, .waiting)
        check.record("[FigCN] CHECK offline")
        XCTAssertFalse(check.allowsRepair)
        check.record("[FigCN] CHECK unmatched")
        check.record("[FigCN] CHECK en")
        XCTAssertEqual(check.stage, .unmatched)
        check.record("[FigCN] CHECK served")
        XCTAssertEqual(check.stage, .served)
    }
}
