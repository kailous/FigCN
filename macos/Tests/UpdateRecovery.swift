// Run with UpdateChecker.swift and BridgeFiles.swift. Only temporary directories are used.
import Foundation

@main
struct UpdateRecovery {
    static func main() throws {
        let fm = FileManager.default
        for mode in ["success", "missing", "rename", "existing"] {
            let root = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            defer { try? fm.removeItem(at: root) }
            let target = root.appendingPathComponent("User's FigCN.app")
            let source = root.appendingPathComponent("new.app")
            let backup = URL(fileURLWithPath: target.path + ".bak")
            try fm.createDirectory(at: target, withIntermediateDirectories: true)
            try Data("old".utf8).write(to: target.appendingPathComponent("version"))
            if mode != "missing" {
                try fm.createDirectory(at: source, withIntermediateDirectories: true)
                try Data("new".utf8).write(to: source.appendingPathComponent("version"))
            }
            if mode == "existing" { try fm.copyItem(at: target, to: backup) }
            var command = UpdateChecker.replacementCommand(target: target.path, source: source.path)
            if mode == "rename" {
                command = "mv() { case \"$1\" in *.stage-*) return 1;; *) /bin/mv \"$@\";; esac; }; " + command
            }
            let proc = Process()
            proc.executableURL = URL(fileURLWithPath: "/bin/sh")
            proc.arguments = ["-c", command]
            proc.standardError = FileHandle.nullDevice
            try proc.run()
            proc.waitUntilExit()
            precondition((proc.terminationStatus == 0) == (mode == "success"))
            let version = try String(contentsOf: target.appendingPathComponent("version"), encoding: .utf8)
            precondition(version == (mode == "success" ? "new" : "old"))
            precondition(fm.fileExists(atPath: backup.path) == (mode == "existing"))
        }
        print("macOS replacement success, missing source, failed rename and preserved backup passed")
    }
}
