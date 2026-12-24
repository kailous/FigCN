import AppKit
import Combine
import SwiftUI

@main
@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    static let shared = AppDelegate()

    let state = AppState()
    private var statusItem: NSStatusItem!
    private var popover: NSPopover!
    private var hostingController: NSHostingController<MenuBarView>!
    private var settingsWindow: NSWindow?
    private var hijackCancellable: AnyCancellable?
    private var normalTrayIcon: NSImage?
    private var hijackedTrayIcon: NSImage?

    static func main() {
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        app.delegate = shared
        app.run()
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        hostingController = NSHostingController(rootView: MenuBarView(state: state))
        if #available(macOS 13.0, *) {
            hostingController.sizingOptions = [.preferredContentSize]
        }

        popover = NSPopover()
        popover.behavior = .transient
        popover.animates = true
        popover.contentViewController = hostingController

        normalTrayIcon = Self.loadTrayIcon()
        hijackedTrayIcon = Self.makeHijackedTrayIcon(base: normalTrayIcon)

        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        if let button = statusItem.button {
            button.image = normalTrayIcon
            button.toolTip = "FigCN — Figma 汉化代理助手"
            button.action = #selector(togglePopover(_:))
            button.target = self
        }

        hijackCancellable = state.$proxyHijacked
            .removeDuplicates()
            .receive(on: DispatchQueue.main)
            .sink { [weak self] hijacked in
                self?.updateStatusItemAppearance(hijacked: hijacked)
            }

        let notifier = ProxyNotificationManager.shared
        notifier.onReclaim = { [weak self] in
            self?.state.reclaimSystemProxy()
        }
        notifier.onIgnore = { [weak self] in
            self?.state.ignoreCurrentHijack()
        }
        notifier.onOpen = { [weak self] in
            self?.showPopover()
        }
        notifier.onOpenUpdate = { [weak self] in
            self?.showPopover()
            self?.state.installAvailableUpdate()
        }
        notifier.configure()
    }

    private func updateStatusItemAppearance(hijacked: Bool) {
        guard let button = statusItem.button else { return }
        if hijacked {
            button.image = hijackedTrayIcon ?? normalTrayIcon
            button.toolTip = "FigCN — 系统代理已被其他工具接管"
        } else {
            button.image = normalTrayIcon
            button.toolTip = "FigCN — Figma 汉化代理助手"
        }
    }

    private static func makeHijackedTrayIcon(base: NSImage?) -> NSImage? {
        guard let base else { return nil }
        let size = NSSize(width: 18, height: 18)
        let img = NSImage(size: size, flipped: false) { rect in
            NSGraphicsContext.saveGraphicsState()
            base.draw(in: rect, from: .zero, operation: .sourceOver, fraction: 1.0)
            NSColor.labelColor.set()
            rect.fill(using: .sourceAtop)
            NSGraphicsContext.restoreGraphicsState()

            let dotSize: CGFloat = 6.5
            let dotRect = NSRect(
                x: rect.width - dotSize - 0.5,
                y: rect.height - dotSize - 0.5,
                width: dotSize,
                height: dotSize
            )
            NSColor.systemOrange.setFill()
            NSBezierPath(ovalIn: dotRect).fill()
            return true
        }
        img.isTemplate = false
        return img
    }

    private func showPopover() {
        guard let button = statusItem.button else { return }
        if !popover.isShown {
            NSApp.activate(ignoringOtherApps: true)
            popover.show(relativeTo: button.bounds, of: button, preferredEdge: .minY)
        }
    }

    func openSettingsWindow(initialTab: SettingsTab = .general) {
        popover.performClose(nil)

        if let win = settingsWindow {
            if let host = win.contentViewController as? NSHostingController<SettingsView> {
                host.rootView = SettingsView(state: state, initialTab: initialTab)
            }
            NSApp.activate(ignoringOtherApps: true)
            win.makeKeyAndOrderFront(nil)
            return
        }

        let host = NSHostingController(rootView: SettingsView(state: state, initialTab: initialTab))
        let win = NSWindow(contentViewController: host)
        win.title = "FigCN 设置"
        win.styleMask = [.titled, .closable, .miniaturizable, .fullSizeContentView]
        win.titlebarAppearsTransparent = true
        win.titleVisibility = .hidden
        win.isMovableByWindowBackground = true
        win.isReleasedWhenClosed = false
        win.setContentSize(NSSize(width: 740, height: 520))
        win.center()
        settingsWindow = win

        NSApp.activate(ignoringOtherApps: true)
        win.makeKeyAndOrderFront(nil)
    }

    private static func loadTrayIcon() -> NSImage? {
        if let img = Bundle.main.image(forResource: "trayTemplate") {
            img.isTemplate = true
            return img
        }
        if let url2x = Bundle.main.url(forResource: "trayTemplate@2x", withExtension: "png"),
           let img = NSImage(contentsOf: url2x) {
            img.size = NSSize(width: 18, height: 18)
            img.isTemplate = true
            return img
        }
        return NSImage(
            systemSymbolName: "globe.asia.australia",
            accessibilityDescription: "FigCN"
        )
    }

    @objc private func togglePopover(_ sender: AnyObject?) {
        guard let button = statusItem.button else { return }
        if popover.isShown {
            popover.performClose(sender)
        } else {
            NSApp.activate(ignoringOtherApps: true)
            popover.show(relativeTo: button.bounds, of: button, preferredEdge: .minY)
        }
    }

    func applicationWillTerminate(_ notification: Notification) {
        if state.phase == .running || state.phase == .starting {
            state.stopProxy()
        }
    }
}
