import Foundation

struct CertificateFailureMonitor {
    enum Action: Equatable { case log, suppress, warn, summary(Int) }
    private var recent: [TimeInterval] = []
    private var lastWarning: TimeInterval?
    private var suppressed = 0

    mutating func record(_ line: String, now: TimeInterval = ProcessInfo.processInfo.systemUptime) -> Action {
        guard line.hasPrefix("[FigCN] MITM 处理失败 (www.figma.com):"),
              line.contains("CertificateUnknown") || line.contains("UnknownCA") else { return .log }

        if let lastWarning {
            suppressed += 1
            guard now - lastWarning >= 60 else { return .suppress }
            self.lastWarning = now
            defer { suppressed = 0 }
            return .summary(suppressed)
        }

        recent.removeAll { now - $0 > 10 }
        recent.append(now)
        guard recent.count >= 3 else { return .log }
        lastWarning = now
        return .warn
    }
}
