import AppKit
import Foundation
import ServiceManagement

enum LaunchAtLoginResult {
    case enabled
    case requiresApproval
    case enabledViaLaunchAgent
    case disabled
}

enum LaunchAtLoginManager {
    private static let launchAgentLabel = "com.rainforest.figcn"

    private static var launchAgentURL: URL {
        FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/LaunchAgents/\(launchAgentLabel).plist")
    }

    private static var isRunningFromAppBundle: Bool {
        Bundle.main.bundleURL.pathExtension.lowercased() == "app"
    }

    static var isEnabled: Bool {
        if isRunningFromAppBundle {
            let status = SMAppService.mainApp.status
            if status == .enabled || status == .requiresApproval {
                return true
            }
        }
        return FileManager.default.fileExists(atPath: launchAgentURL.path)
    }

    static var requiresApproval: Bool {
        guard isRunningFromAppBundle else { return false }
        return SMAppService.mainApp.status == .requiresApproval
    }

    @discardableResult
    static func setEnabled(_ enabled: Bool) throws -> LaunchAtLoginResult {
        if enabled {
            if isRunningFromAppBundle {
                do {
                    try SMAppService.mainApp.register()
                    // 若此前存在回退 LaunchAgent，注册成功后清理避免重复拉起
                    removeLaunchAgentIfNeeded()
                    if SMAppService.mainApp.status == .requiresApproval {
                        return .requiresApproval
                    }
                    return .enabled
                } catch {
                    // 开源未公证构建或特殊目录（如未移入 /Applications）时回退至用户级 LaunchAgent
                    try installLaunchAgent()
                    return .enabledViaLaunchAgent
                }
            } else {
                try installLaunchAgent()
                return .enabledViaLaunchAgent
            }
        } else {
            var lastError: Error?
            if isRunningFromAppBundle {
                let status = SMAppService.mainApp.status
                if status == .enabled || status == .requiresApproval {
                    do {
                        try SMAppService.mainApp.unregister()
                    } catch {
                        lastError = error
                    }
                }
            }
            removeLaunchAgentIfNeeded()
            if let lastError, isEnabled {
                throw lastError
            }
            return .disabled
        }
    }

    static func openSystemLoginItemsSettings() {
        if let url = URL(string: "x-apple.systempreferences:com.apple.LoginItems-Settings.extension") {
            NSWorkspace.shared.open(url)
        }
    }

    private static func installLaunchAgent() throws {
        let executablePath: String
        if let exec = Bundle.main.executableURL?.path, !exec.isEmpty {
            executablePath = exec
        } else {
            executablePath = ProcessInfo.processInfo.arguments.first ?? ""
        }
        guard !executablePath.isEmpty else {
            throw NSError(
                domain: "FigCN.LaunchAtLogin",
                code: 1,
                userInfo: [NSLocalizedDescriptionKey: "无法定位当前应用可执行文件路径"]
            )
        }

        let dir = launchAgentURL.deletingLastPathComponent()
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)

        let plist: [String: Any] = [
            "Label": launchAgentLabel,
            "ProgramArguments": [executablePath, "--autostart"],
            "RunAtLoad": true,
            "KeepAlive": false,
            "ProcessType": "Interactive"
        ]
        let data = try PropertyListSerialization.data(fromPropertyList: plist, format: .xml, options: 0)
        try data.write(to: launchAgentURL, options: .atomic)
    }

    private static func removeLaunchAgentIfNeeded() {
        if FileManager.default.fileExists(atPath: launchAgentURL.path) {
            try? FileManager.default.removeItem(at: launchAgentURL)
        }
    }
}
