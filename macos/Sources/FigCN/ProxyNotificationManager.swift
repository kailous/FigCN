import Foundation
import UserNotifications

@MainActor
final class ProxyNotificationManager: NSObject, UNUserNotificationCenterDelegate {
    static let shared = ProxyNotificationManager()

    private static let categoryIdentifier = "FIGCN_PROXY_HIJACKED"
    private static let reclaimActionIdentifier = "FIGCN_RECLAIM_PROXY"
    private static let ignoreActionIdentifier = "FIGCN_IGNORE_HIJACK"
    private static let notificationIdentifier = "figcn.proxy.hijacked"
    private static let updateCategoryIdentifier = "FIGCN_UPDATE_AVAILABLE"
    private static let updateDownloadActionIdentifier = "FIGCN_UPDATE_DOWNLOAD"
    private static let updateNotificationIdentifier = "figcn.update.available"

    var onReclaim: (() -> Void)?
    var onIgnore: (() -> Void)?
    var onOpen: (() -> Void)?
    var onOpenUpdate: (() -> Void)?

    private var isConfigured = false

    private var isBundledApp: Bool {
        Bundle.main.bundleIdentifier != nil
    }

    func configure() {
        guard isBundledApp, !isConfigured else { return }
        isConfigured = true

        let center = UNUserNotificationCenter.current()
        center.delegate = self

        let reclaimAction = UNNotificationAction(
            identifier: Self.reclaimActionIdentifier,
            title: "恢复汉化",
            options: []
        )
        let ignoreAction = UNNotificationAction(
            identifier: Self.ignoreActionIdentifier,
            title: "保持当前网络",
            options: []
        )
        let category = UNNotificationCategory(
            identifier: Self.categoryIdentifier,
            actions: [reclaimAction, ignoreAction],
            intentIdentifiers: [],
            options: []
        )
        let downloadAction = UNNotificationAction(
            identifier: Self.updateDownloadActionIdentifier,
            title: "立即更新",
            options: [.foreground]
        )
        let updateCategory = UNNotificationCategory(
            identifier: Self.updateCategoryIdentifier,
            actions: [downloadAction],
            intentIdentifiers: [],
            options: []
        )
        center.setNotificationCategories([category, updateCategory])

        center.requestAuthorization(options: [.alert, .sound]) { _, _ in }
    }

    static let keepTitle = "请保持 FigCN 为系统代理"
    static let keepBody = "FigCN 已自动恢复两次。其他代理工具保持运行即可，若提示接管系统代理，请选择取消。"

    func sendKeepProxyReminder() {
        guard isBundledApp else { return }
        if !isConfigured { configure() }
        let content = UNMutableNotificationContent()
        content.title = Self.keepTitle
        content.body = Self.keepBody
        let request = UNNotificationRequest(identifier: Self.notificationIdentifier, content: content, trigger: nil)
        UNUserNotificationCenter.current().add(request) { _ in }
    }

    func sendProxyHijackedNotification(isReminder: Bool) {
        guard isBundledApp else { return }
        if !isConfigured {
            configure()
        }

        let content = UNMutableNotificationContent()
        content.title = isReminder ? "FigCN 系统代理仍处于被接管状态" : "FigCN 系统代理已被其他工具接管"
        content.body = isReminder
            ? "检测到你正在使用 Figma，当前系统代理未指向 FigCN，汉化可能暂时失效。"
            : "系统代理已被其他工具（如 Clash/Surge）修改，FigCN 汉化可能暂时失效。"
        content.sound = .default
        content.categoryIdentifier = Self.categoryIdentifier

        let request = UNNotificationRequest(
            identifier: Self.notificationIdentifier,
            content: content,
            trigger: nil
        )
        UNUserNotificationCenter.current().add(request) { _ in }
    }

    private var pendingResources = Set<String>()
    private var resourceTask: Task<Void, Never>?

    func recordUpdates(_ output: String) {
        let prefix = "[FigCN] UPDATED "
        let names = ["语言包", "字体词典", "插件词典", "注入字典", "增强规则"]
        for line in output.split(separator: "\n") where line.hasPrefix(prefix) {
            let name = String(line.dropFirst(prefix.count))
            guard names.contains(name), pendingResources.insert(name).inserted else { continue }
            resourceTask?.cancel()
            resourceTask = Task { @MainActor in
                do { try await Task.sleep(nanoseconds: 3_000_000_000) } catch { return }
                let list = names.filter(self.pendingResources.contains).joined(separator: "、")
                self.pendingResources.removeAll()
                guard self.isBundledApp else { return }
                self.configure()
                let content = UNMutableNotificationContent()
                content.title = "FigCN 资源已更新"
                content.body = list + "已更新。重新加载 Figma 页面即可查看最新内容。"
                let request = UNNotificationRequest(identifier: "figcn.resources.updated", content: content, trigger: nil)
                try? await UNUserNotificationCenter.current().add(request)
            }
        }
    }

    func sendUpdateAvailableNotification(version: String, notes: String?) {
        guard isBundledApp else { return }
        if !isConfigured {
            configure()
        }

        let content = UNMutableNotificationContent()
        content.title = "FigCN 发现新版本 v\(version)"
        content.body = (notes?.isEmpty == false)
            ? notes!
            : "点击前往下载最新版 FigCN。"
        content.sound = .default
        content.categoryIdentifier = Self.updateCategoryIdentifier

        let request = UNNotificationRequest(
            identifier: Self.updateNotificationIdentifier,
            content: content,
            trigger: nil
        )
        UNUserNotificationCenter.current().add(request) { _ in }
    }

    func clearProxyHijackedNotification() {
        guard isBundledApp else { return }
        let center = UNUserNotificationCenter.current()
        center.removeDeliveredNotifications(withIdentifiers: [Self.notificationIdentifier])
        center.removePendingNotificationRequests(withIdentifiers: [Self.notificationIdentifier])
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        completionHandler([.banner, .sound])
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        let actionId = response.actionIdentifier
        let categoryId = response.notification.request.content.categoryIdentifier
        Task { @MainActor in
            switch actionId {
            case Self.reclaimActionIdentifier:
                self.onReclaim?()
            case Self.ignoreActionIdentifier:
                self.onIgnore?()
            case Self.updateDownloadActionIdentifier:
                self.onOpenUpdate?()
            case UNNotificationDefaultActionIdentifier:
                if categoryId == Self.updateCategoryIdentifier {
                    self.onOpenUpdate?()
                } else {
                    self.onOpen?()
                }
            default:
                break
            }
            completionHandler()
        }
    }
}
