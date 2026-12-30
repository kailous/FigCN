import Foundation

final class CoreProcessManager {
    private var process: Process?
    private let lock = NSLock()

    static func resolveCoreBinary() -> URL? {
        // 1. 打包后优先从 .app/Contents/MacOS/figcn-core 或 Resources 查找
        if let aux = Bundle.main.url(forAuxiliaryExecutable: "figcn-core"),
           FileManager.default.isExecutableFile(atPath: aux.path) {
            return aux
        }
        if let res = Bundle.main.resourceURL?.appendingPathComponent("figcn-core"),
           FileManager.default.isExecutableFile(atPath: res.path) {
            return res
        }

        // 2. 开发期回退：查找仓库 core/target/release/figcn-core
        let candidates = [
            URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
                .appendingPathComponent("core/target/release/figcn-core"),
            URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
                .deletingLastPathComponent()
                .appendingPathComponent("core/target/release/figcn-core"),
            URL(fileURLWithPath: "/Users/kailous/Documents/Repos/FigCN/core/target/release/figcn-core")
        ]
        for url in candidates where FileManager.default.isExecutableFile(atPath: url.path) {
            return url
        }
        return nil
    }

    func start(
        host: String,
        port: Int,
        upstream: String?,
        fastDirect: Bool,
        enhancePluginSearch: Bool,
        enhanceFontPicker: Bool,
        enhanceUi3Toolbar: Bool,
        enhancePluginSidebar: Bool,
        mcpEnabled: Bool,
        mcpPort: Int,
        onLog: @escaping @Sendable (String) -> Void,
        onReady: @escaping @Sendable (Int) -> Void,
        onExit: @escaping @Sendable (Int32) -> Void
    ) throws {
        guard let bin = Self.resolveCoreBinary() else {
            throw NSError(
                domain: "FigCN.Core",
                code: 404,
                userInfo: [NSLocalizedDescriptionKey: "未找到 figcn-core 内核二进制文件，请先编译 core/。"]
            )
        }

        stop()

        let proc = Process()
        proc.executableURL = bin
        var args = ["serve", "--host", host, "--port", String(port), "--auto-port"]
        if let upstream, !upstream.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            args += ["--upstream", upstream.trimmingCharacters(in: .whitespacesAndNewlines)]
        }
        if fastDirect {
            args += ["--fast-direct"]
        }
        if enhancePluginSearch {
            args += ["--enhance-plugin-search"]
        }
        if enhanceFontPicker {
            args += ["--enhance-font-picker"]
        }
        if enhanceUi3Toolbar {
            args += ["--enhance-ui3-toolbar"]
        }
        if enhancePluginSidebar {
            args += ["--enhance-plugin-sidebar"]
        }
        if mcpEnabled {
            args += ["--mcp", "--mcp-port", String(mcpPort)]
        }
        proc.arguments = args

        let outPipe = Pipe()
        let errPipe = Pipe()
        proc.standardOutput = outPipe
        proc.standardError = errPipe

        final class OutputLines: @unchecked Sendable {
            private let lock = NSLock()
            private var pending = Data()
            private var fired = false

            func consume(_ data: Data) {
                lock.lock()
                defer { lock.unlock() }
                pending.append(data)
                while let end = pending.firstIndex(of: 10) {
                    let line = String(decoding: pending[..<end], as: UTF8.self)
                    pending.removeSubrange(...end)
                    onLine(line)
                    if !fired, line.hasPrefix("[FigCN] READY "),
                       let last = line.split(separator: ":").last,
                       let port = Int(last), (1...65535).contains(port) {
                        fired = true
                        ready(port)
                    }
                }
            }
            let onLine: @Sendable (String) -> Void
            let ready: @Sendable (Int) -> Void
            init(log: @escaping @Sendable (String) -> Void, ready: @escaping @Sendable (Int) -> Void) {
                self.onLine = log
                self.ready = ready
            }
        }
        let output = OutputLines(log: onLog, ready: onReady)
        outPipe.fileHandleForReading.readabilityHandler = { output.consume($0.availableData) }
        errPipe.fileHandleForReading.readabilityHandler = { fh in
            for line in String(decoding: fh.availableData, as: UTF8.self).split(separator: "\n") {
                onLog(String(line))
            }
        }

        proc.terminationHandler = { [weak self] p in
            outPipe.fileHandleForReading.readabilityHandler = nil
            errPipe.fileHandleForReading.readabilityHandler = nil
            self?.lock.lock()
            if self?.process === p {
                self?.process = nil
            }
            self?.lock.unlock()
            onExit(p.terminationStatus)
        }

        try proc.run()
        lock.lock()
        self.process = proc
        lock.unlock()
    }

    func stop() {
        lock.lock()
        let proc = self.process
        self.process = nil
        lock.unlock()

        guard let proc, proc.isRunning else { return }
        proc.terminate()
        let deadline = Date().addingTimeInterval(1.5)
        while proc.isRunning && Date() < deadline {
            Thread.sleep(forTimeInterval: 0.05)
        }
        if proc.isRunning {
            kill(proc.processIdentifier, SIGKILL)
        }
    }

    static func runOneShot(_ args: [String]) throws -> String {
        guard let bin = resolveCoreBinary() else {
            throw NSError(
                domain: "FigCN.Core",
                code: 404,
                userInfo: [NSLocalizedDescriptionKey: "未找到 figcn-core 二进制文件"]
            )
        }
        let proc = Process()
        proc.executableURL = bin
        proc.arguments = args
        let outPipe = Pipe()
        let errPipe = Pipe()
        proc.standardOutput = outPipe
        proc.standardError = errPipe
        try proc.run()
        // Drain large template responses before waiting for the child to exit.
        let out = String(data: outPipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
        proc.waitUntilExit()
        if proc.terminationStatus != 0 {
            let err = String(data: errPipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
            throw NSError(
                domain: "FigCN.Core",
                code: Int(proc.terminationStatus),
                userInfo: [NSLocalizedDescriptionKey: args.first == "update-cache" ? out + "\n" + err : (err.isEmpty ? out : err)]
            )
        }
        return out.trimmingCharacters(in: .whitespacesAndNewlines)
    }
}
