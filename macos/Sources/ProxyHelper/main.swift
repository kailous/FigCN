import Darwin
import Foundation

import ProxyPolicy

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
        .filter { !$0.isEmpty && !$0.hasPrefix("An asterisk") && !$0.hasPrefix("*") }
}

func isValidHost(_ host: String) -> Bool {
    let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: ".-:"))
    return !host.isEmpty && host.unicodeScalars.allSatisfy { allowed.contains($0) }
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
        case "policy-version":
            print("2")
            return 0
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
                guard let snap = backup.services[svc] else { continue }
                let current = try NetworkServiceBackup { try runNetworkSetup([$0, svc]) }
                for command in snap.restoreCommands(service: svc, current: current, owned: backup.owned) {
                    try runNetworkSetup(command)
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
