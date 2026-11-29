import Darwin
import Foundation

struct NetworkServiceBackup: Codable {
    var webOutput: String
    var secOutput: String
    var autoURLOutput: String
    var autoStateOutput: String
}

struct ProxyBackupFile: Codable {
    var timestamp: TimeInterval
    var services: [String: NetworkServiceBackup]
}

@discardableResult
func runNetworkSetup(_ args: [String]) throws -> String {
    let proc = Process()
    proc.executableURL = URL(fileURLWithPath: "/usr/sbin/networksetup")
    proc.arguments = args
    let outPipe = Pipe()
    let errPipe = Pipe()
    proc.standardOutput = outPipe
    proc.standardError = errPipe
    try proc.run()
    proc.waitUntilExit()
    let out = String(data: outPipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
    if proc.terminationStatus != 0 {
        let err = String(data: errPipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
        throw NSError(
            domain: "FigCN.ProxyHelper",
            code: Int(proc.terminationStatus),
            userInfo: [NSLocalizedDescriptionKey: err.isEmpty ? out : err]
        )
    }
    return out
}

func listNetworkServices() throws -> [String] {
    let output = try runNetworkSetup(["-listallnetworkservices"])
    return output
        .split(separator: "\n")
        .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
        .filter { !$0.isEmpty && !$0.hasPrefix("An asterisk") }
}

func isValidHost(_ host: String) -> Bool {
    let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: ".-:"))
    return !host.isEmpty && host.unicodeScalars.allSatisfy { allowed.contains($0) }
}

func firstMatch(_ text: String, pattern: String) -> String? {
    guard let regex = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]) else {
        return nil
    }
    let range = NSRange(text.startIndex..., in: text)
    guard let match = regex.firstMatch(in: text, range: range),
          let r = Range(match.range(at: 1), in: text) else {
        return nil
    }
    return text[r].trimmingCharacters(in: .whitespacesAndNewlines)
}

func main() -> Int32 {
    // 提升 real UID 为 root，确保 networksetup 不弹窗
    setuid(0)
    setgid(0)

    let args = CommandLine.arguments
    guard args.count >= 2 else {
        fputs("Usage: figcn-proxy-helper <set host port | restore backup_path>\n", stderr)
        return 1
    }

    do {
        switch args[1] {
        case "set":
            guard args.count == 4,
                  isValidHost(args[2]),
                  let port = Int(args[3]),
                  (1...65535).contains(port) else {
                fputs("Invalid arguments for set\n", stderr)
                return 2
            }
            let host = args[2]
            let portStr = String(port)
            let services = try listNetworkServices()
            for svc in services {
                try runNetworkSetup(["-setautoproxystate", svc, "off"])
                try runNetworkSetup(["-setwebproxy", svc, host, portStr])
                try runNetworkSetup(["-setwebproxystate", svc, "on"])
                try runNetworkSetup(["-setsecurewebproxy", svc, host, portStr])
                try runNetworkSetup(["-setsecurewebproxystate", svc, "on"])
            }
            return 0

        case "restore":
            guard args.count == 3 else {
                fputs("Invalid arguments for restore\n", stderr)
                return 2
            }
            let backupURL = URL(fileURLWithPath: args[2])
            let data = try Data(contentsOf: backupURL)
            let backup = try JSONDecoder().decode(ProxyBackupFile.self, from: data)
            let services = try listNetworkServices()

            for svc in services {
                guard let snap = backup.services[svc] else {
                    try runNetworkSetup(["-setwebproxystate", svc, "off"])
                    try runNetworkSetup(["-setsecurewebproxystate", svc, "off"])
                    try runNetworkSetup(["-setautoproxystate", svc, "off"])
                    continue
                }

                let webOn = snap.webOutput.range(of: #"Enabled:\s+Yes"#, options: [.regularExpression, .caseInsensitive]) != nil
                let wHost = firstMatch(snap.webOutput, pattern: #"Server:\s+(.+)"#)
                let wPort = firstMatch(snap.webOutput, pattern: #"Port:\s+(\d+)"#)
                if webOn, let wHost, let wPort, !wHost.isEmpty {
                    try runNetworkSetup(["-setwebproxy", svc, wHost, wPort])
                    try runNetworkSetup(["-setwebproxystate", svc, "on"])
                } else {
                    try runNetworkSetup(["-setwebproxystate", svc, "off"])
                }

                let secOn = snap.secOutput.range(of: #"Enabled:\s+Yes"#, options: [.regularExpression, .caseInsensitive]) != nil
                let sHost = firstMatch(snap.secOutput, pattern: #"Server:\s+(.+)"#)
                let sPort = firstMatch(snap.secOutput, pattern: #"Port:\s+(\d+)"#)
                if secOn, let sHost, let sPort, !sHost.isEmpty {
                    try runNetworkSetup(["-setsecurewebproxy", svc, sHost, sPort])
                    try runNetworkSetup(["-setsecurewebproxystate", svc, "on"])
                } else {
                    try runNetworkSetup(["-setsecurewebproxystate", svc, "off"])
                }

                let autoOn = snap.autoStateOutput.range(of: #"Yes"#, options: [.caseInsensitive]) != nil
                let autoURL = firstMatch(snap.autoURLOutput, pattern: #"URL:\s+(.+)"#)
                if autoOn, let autoURL, !autoURL.isEmpty, autoURL != "(null)" {
                    try runNetworkSetup(["-setautoproxyurl", svc, autoURL])
                    try runNetworkSetup(["-setautoproxystate", svc, "on"])
                } else {
                    try runNetworkSetup(["-setautoproxystate", svc, "off"])
                }
            }
            return 0

        default:
            fputs("Unknown command\n", stderr)
            return 1
        }
    } catch {
        fputs("Error: \(error.localizedDescription)\n", stderr)
        return 3
    }
}

exit(main())
