import AppKit
import SwiftUI

final class FloatingPanel: NSPanel {
    override var canBecomeKey: Bool { true }
    var onEscape: () -> Void = {}
    override func cancelOperation(_ sender: Any?) { onEscape() }
}

@MainActor final class MenuApp: NSObject, NSApplicationDelegate {
    let model = Runtime.connect()
    private lazy var foregroundReader = ForegroundReader(model:model)
    private let drag = ProjectDrag()
    private var afterOpen: Task<Void, Never>?
    private lazy var desktop = Desktop(model: model)

    private let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    private let panel = FloatingPanel(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel],
                                      backing: .buffered, defer: true)
    private var opening: DispatchWorkItem?
    private var closing: DispatchWorkItem?
    private var preview = false
    private var mouseMonitor: Any?

    func applicationDidFinishLaunching(_ notification: Notification) {
        guard let button = item.button else { return }
        // Start near the system controls on crowded displays. Keep any later
        // position chosen by the user with Command-drag.
        UserDefaults.standard.register(defaults: ["NSStatusItem Preferred Position Tempo": 460])
        if !Runtime.isolated {item.autosaveName = "Tempo"}
        button.image = Self.idleIcon
        NSWorkspace.shared.notificationCenter.addObserver(self, selector: #selector(refreshIndicator),
            name: NSWorkspace.accessibilityDisplayOptionsDidChangeNotification, object: nil)
        NSWorkspace.shared.notificationCenter.addObserver(self, selector: #selector(woke),
            name: NSWorkspace.didWakeNotification, object: nil)
        button.imagePosition = .imageLeading
        button.font = NSFont(name: "Allo-SemiBold", size: 13) ?? .systemFont(ofSize: 13, weight: .semibold)
        button.title = "Tempo"
        button.toolTip = "AgentTempo"
        button.target = self
        button.action = #selector(toggle)
        button.sendAction(on: [.leftMouseUp, .rightMouseUp])
        // A mirrored status item can live in a system-owned proxy window.
        // Observe motion only and check our own window bounds on menu-bar entry.
        if !Runtime.isolated { installHover() } else {item.isVisible=false}
        NotificationCenter.default.addObserver(self, selector: #selector(updateScreens),
            name: NSApplication.didChangeScreenParametersNotification, object: nil)
        panel.onEscape = { [weak self] in self?.hide() }
        panel.isFloatingPanel = true
        panel.level = .popUpMenu
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .transient]
        panel.isReleasedWhenClosed = false
        panel.hidesOnDeactivate = false
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.appearance = NSAppearance(named: .darkAqua)
        panel.title = "AgentTempo Menu"
        model.close = { [weak self] in self?.hide() }
        model.onOpen = { [weak self] in
            guard let self else { return }
            self.afterOpen?.cancel()
            self.afterOpen = Task { [weak self] in
                do {
                    try await Task.sleep(for: .milliseconds(90))
                    guard let self else { return }
                    if !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
                        await NSAnimationContext.runAnimationGroup { context in
                            context.duration = 0.08
                            self.panel.animator().alphaValue = 0
                        }
                        try Task.checkCancellation()
                    }
                    self.hide()
                } catch { return }
            }
        }
        model.onStatus = { [weak self] in self?.update(); self?.desktop.sync() }
        update()
        model.showBoard = { [weak self] in self?.openBoard() }
        desktop.installMenus()
        model.start()
        if !Runtime.isolated { foregroundReader.start() }
        if Runtime.benchmark { item.isVisible = false; desktop.runTests(); return }
        if !CommandLine.arguments.contains("--menu-only") && !CommandLine.arguments.contains("--preview") {
            openBoard()
        }
        if CommandLine.arguments.contains("--preview") {
            preview = true
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [weak self] in self?.showPreview() }
        }
    }

    // Monochrome version of public/favicon.svg. The cutout takes on the
    // menu bar background and AppKit handles light, dark and selected states.
    private static let idleIcon = menuIcon(strength: 1, waiting: false)
    private static let waitingIcon = menuIcon(strength: 1, waiting: true)
    // Idle is already fully cut out. A slightly wider stroke gives unread
    // a brighter edge without changing the template color or bounds.
    private static let unreadIcon = menuIcon(strength: 1, waiting: false, width: 2.35)
    private static let frames = [false, true].map { waiting in
        (0...8).map { i in
            menuIcon(strength: 0.24 + 0.76 * CGFloat(i) / 8, waiting: waiting)
        }
    }

    private static func menuIcon(strength: CGFloat, waiting: Bool, width: CGFloat = 1.7) -> NSImage {
        let icon = NSImage(size: NSSize(width: 18, height: 18), flipped: true) { rect in
            NSColor.black.setFill()
            NSBezierPath(roundedRect: rect, xRadius: 4.8, yRadius: 4.8).fill()
            guard let context = NSGraphicsContext.current?.cgContext else { return false }
            context.setBlendMode(.clear)
            context.setLineCap(.round)
            context.setLineJoin(.round)
            context.setLineWidth(2)
            context.move(to: CGPoint(x: 4.2, y: 13.2))
            context.addLine(to: CGPoint(x: 8.1, y: 4.8))
            context.addCurve(to: CGPoint(x: 9.9, y: 4.8),
                             control1: CGPoint(x: 8.45, y: 4), control2: CGPoint(x: 9.55, y: 4))
            context.addLine(to: CGPoint(x: 13.8, y: 13.2))
            context.strokePath()
            context.setBlendMode(.destinationOut)
            context.setAlpha(strength)
            context.setLineWidth(width)
            context.move(to: CGPoint(x: 5.8, y: 10.5))
            context.addLine(to: CGPoint(x: 12.2, y: 10.5))
            context.strokePath()
            if waiting {
                // Cut a halo inside the existing tile. Keep its 18 pt hit area unchanged.
                context.setAlpha(1)
                context.setBlendMode(.clear)
                context.fillEllipse(in: CGRect(x: 11, y: -1, width: 8, height: 8))
                context.setBlendMode(.normal)
                context.setFillColor(NSColor.black.cgColor)
                context.fillEllipse(in: CGRect(x: 12.6, y: 0.6, width: 4.8, height: 4.8))
            }
            return true
        }
        icon.isTemplate = true
        return icon
    }

    @objc private func woke() { model.refresh() }
    @objc private func refreshIndicator() { update() }

    // AppKit mirrors the image to other displays, but not a custom layer mask.
    private var pulse: Timer?
    private var phase = 0
    private var waiting = false

    @objc private func tick() {
        phase = (phase + 1) % 16
        item.button?.image = Self.frames[waiting ? 1 : 0][abs(8 - phase)]
    }

    private func update() {
        guard let button = item.button else { return }
        let counts = model.activeSignals
        let online = model.connection.hasPrefix("Local")
        let running = online && counts[0] > 0
        waiting = online && counts[1] > 0
        let animate = running && !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        if animate && pulse == nil {
            let timer = Timer(timeInterval: 0.16, target: self, selector: #selector(tick), userInfo: nil, repeats: true)
            timer.tolerance = 0.025
            RunLoop.main.add(timer, forMode: .common)
            pulse = timer
        } else if !animate {
            pulse?.invalidate()
            pulse = nil
            phase = 0
        }
        let icon = running ? Self.frames[waiting ? 1 : 0][animate ? abs(8 - phase) : 3]
            : waiting ? Self.waitingIcon : online && counts[2] > 0 ? Self.unreadIcon : Self.idleIcon
        if button.image !== icon { button.image = icon }
        let description = online
            ? "AgentTempo, \(counts[0]) running, \(counts[1]) need you, \(counts[2]) unread"
            : "AgentTempo, " + model.connection
        button.setAccessibilityLabel(description)
    }

    private var localMonitor: Any?
    private var hoverMonitor: Any?
    private var strips = [NSRect]()
    private var pointerOnButton = false
    private var hoverFrame: NSRect?

    @objc private func updateScreens() {
        strips = NSScreen.screens.map { screen in
            NSRect(x: screen.frame.minX, y: screen.frame.maxY - 32,
                   width: screen.frame.width, height: 32)
        }
        hoverFrame = nil
    }

    private func installHover() {
        updateScreens()
        localMonitor = NSEvent.addLocalMonitorForEvents(matching: [.mouseMoved, .leftMouseDown, .rightMouseDown, .keyDown]) { [weak self] event in
            if event.type == .keyDown {
                if event.keyCode == 53, let self, self.drag.project != nil {
                    self.drag.cancelled = true
                    self.drag.settle()
                    return nil
                }
                return event
            }
            if let self, event.window !== self.panel {
                if event.type == .mouseMoved { self.trackPointer() }
                else if event.window !== self.item.button?.window { self.dismissOutsidePanel() }
            }
            return event
        }
        hoverMonitor = NSEvent.addGlobalMonitorForEvents(matching: .mouseMoved) { [weak self] _ in self?.trackPointer() }
    }

    private func trackPointer() {
        let point = NSEvent.mouseLocation
        if panel.isVisible {
            if panel.frame.contains(point) || hoverFrame?.contains(point) == true {
                closing?.cancel()
                closing = nil
                return
            }
            // Also handle fast exits that skipped the tracking area entirely.
            if closing == nil && !model.locked { scheduleClose() }
        }
        if self.pointerOnButton {
            if self.hoverFrame?.contains(point) == true { return }
            self.leftButton()
        }
        guard self.strips.contains(where: { $0.contains(point) }) else {
            self.opening?.cancel()
            self.opening = nil
            return
        }
        // Resolve the current status item only after a short dwell.
        // Never enumerate windows on each pointer event.
        if self.opening == nil { self.beginHover() }
    }

    private func statusFrame(at point: NSPoint) -> NSRect? {
        guard let top = NSScreen.screens.first?.frame.maxY,
              let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements],
                                                       kCGNullWindowID) as? [[String:Any]] else { return nil }
        for window in windows where window[kCGWindowOwnerPID as String] as? Int32 == ProcessInfo.processInfo.processIdentifier {
            guard let values = window[kCGWindowBounds as String] as? [String:CGFloat],
                  let x = values["X"], let y = values["Y"], let width = values["Width"],
                  let height = values["Height"], height <= 40, width < 180 else { continue }
            let frame = NSRect(x: x, y: top - y - height, width: width, height: height)
            if frame.contains(point) { return frame }
        }
        return nil
    }

    private func leftButton() {
        pointerOnButton = false
        opening?.cancel()
        opening = nil
        scheduleClose()
    }

    private func beginHover() {
        let task = DispatchWorkItem { [weak self] in
            guard let self else { return }
            self.opening = nil
            guard let frame = self.statusFrame(at: NSEvent.mouseLocation),
                  let screen = NSScreen.screens.first(where: { $0.frame.intersects(frame) }) else { return }
            self.closing?.cancel()
            self.closing = nil
            self.hoverFrame = frame
            self.pointerOnButton = true
            self.preview = false
            self.show(screen, center: frame.midX)
        }
        let deadline = DispatchTime.now() + .milliseconds(180)
        guard !(panel.contentView is NSHostingView<MenuPanel>) else {
            opening = task
            DispatchQueue.main.asyncAfter(deadline: deadline, execute: task)
            return
        }
        // Mount offscreen during the existing dwell, then recheck the pointer
        // at the original deadline. A fly-by never opens a window.
        let prepare = DispatchWorkItem { [weak self] in
            guard let self else { return }
            self.opening = task
            DispatchQueue.main.asyncAfter(deadline: deadline, execute: task)
            guard !self.panel.isVisible,
                  let frame = self.statusFrame(at: NSEvent.mouseLocation),
                  let screen = NSScreen.screens.first(where: { $0.frame.intersects(frame) }) else { return }
            self.preparePanel(screen, center: frame.midX)
            self.retirePanel()
        }
        opening = prepare
        DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(35), execute: prepare)
    }

    private func showPreview() {
        guard preview else { return }
        let screen = NSScreen.screens.first { $0.localizedName.contains("Built-in") } ?? NSScreen.main
        if let screen { show(screen, center: screen.visibleFrame.maxX - 354) }
    }

    @objc(mouseEntered:) func mouseEntered(with event: NSEvent) {
        closing?.cancel()
        closing = nil
        pointerOnButton = false
    }

    @objc(mouseExited:) func mouseExited(with event: NSEvent) {
        opening?.cancel()
        opening = nil
        scheduleClose()
    }

    private func scheduleClose() {
        closing?.cancel()
        let task = DispatchWorkItem { [weak self] in
            guard let self else { return }
            self.closing = nil
            let point = NSEvent.mouseLocation
            guard !self.model.locked, self.panel.isVisible,
                  !self.panel.frame.contains(point), self.hoverFrame?.contains(point) != true else { return }
            self.hide()
        }
        closing = task
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.34, execute: task)
    }

    @objc func toggle() {
        opening?.cancel()
        opening = nil
        closing?.cancel()
        closing = nil
        if NSApp.currentEvent?.type == .rightMouseUp {
            let menu = NSMenu()
            menu.addItem(withTitle: "Open full board", action: #selector(openBoard), keyEquivalent: "").target = self
            menu.addItem(withTitle: "Quit AgentTempo", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
            if let button = item.button { menu.popUp(positioning: nil, at: .zero, in: button) }
            return
        }
        if panel.isVisible && (model.locked || panel.isKeyWindow) { hide() }
        else {
            showAtButton()
            panel.makeKey()
        }
    }

    @objc func openBoard() { hide(); desktop.showBoard() }

    private func showAtButton() {
        preview = false
        if let frame = statusFrame(at: NSEvent.mouseLocation),
           let screen = NSScreen.screens.first(where: { $0.frame.intersects(frame) }) {
            hoverFrame = frame
            pointerOnButton = true
            show(screen, center: frame.midX)
            return
        }
        guard let window = item.button?.window, let screen = window.screen else { return }
        hoverFrame = window.frame
        pointerOnButton = true
        show(screen, center: window.frame.midX)
    }

    private var releasePanel: Task<Void, Never>?
    private func mountPanel() {
        releasePanel?.cancel()
        releasePanel = nil
        guard !(panel.contentView is NSHostingView<MenuPanel>) else { return }
        let host = NSHostingView(rootView: MenuPanel(model: model, drag: drag))
        host.sizingOptions = []
        host.addTrackingArea(NSTrackingArea(rect: .zero, options: [.activeAlways, .mouseEnteredAndExited, .inVisibleRect],
                                            owner: self, userInfo: nil))
        panel.contentView = host
        host.layoutSubtreeIfNeeded()
    }

    // Keep rapid reopens warm. Discard the view graph only after a quiet
    // interval, without stopping the status streams or the menu model.
    private func retirePanel() {
        guard panel.contentView is NSHostingView<MenuPanel> else { return }
        releasePanel?.cancel()
        releasePanel = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(12)) } catch { return }
            guard let self, !panel.isVisible else { return }
            panel.contentView = nil
            drag.cards.removeAll()
            drag.folders.removeAll()
            releasePanel = nil
            await Task.yield()
            if !panel.isVisible { malloc_zone_pressure_relief(nil, 0) }
        }
    }

    private func preparePanel(_ screen: NSScreen, center: CGFloat) {
        let frame = screen.visibleFrame
        let width = min(frame.width - 20, 686)
        let height = min(frame.height - 40, 497)
        let x = max(frame.minX + 10, min(center - width/2, frame.maxX - width - 10))
        let top = min(frame.maxY, screen.frame.maxY - 25) - 5
        panel.setFrame(NSRect(x: x, y: top - height, width: width, height: height), display: true)
        mountPanel()
    }

    private func show(_ screen: NSScreen, center: CGFloat) {
        preparePanel(screen, center: center)
        if !panel.isVisible { model.checkFolders() }
        panel.orderFrontRegardless()
        if mouseMonitor == nil {
            mouseMonitor = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self] _ in
                self?.dismissOutsidePanel()
            }
        }
    }

    private func dismissOutsidePanel() {
        guard panel.isVisible, !model.locked, !panel.frame.contains(NSEvent.mouseLocation) else { return }
        hide()
    }

    private func hide() {
        afterOpen?.cancel()
        afterOpen = nil
        drag.clear()
        drag.cancelled = false
        preview = false
        opening?.cancel()
        opening = nil
        closing?.cancel()
        closing = nil
        pointerOnButton = false
        hoverFrame = nil
        panel.orderOut(nil)
        retirePanel()
        panel.alphaValue = 1
        if let mouseMonitor { NSEvent.removeMonitor(mouseMonitor); self.mouseMonitor = nil }
        model.locked = false
        model.query = ""
    }


    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard desktop.readerHost != nil else{return .terminateNow}
        desktop.checkSave{ ok in
            DispatchQueue.main.async { sender.reply(toApplicationShouldTerminate:ok) }
        }
        return .terminateLater
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        hide(); desktop.show()
        return true
    }
}

MainActor.assumeIsolated {
    let application = NSApplication.shared
    let delegate = MenuApp()
    application.setActivationPolicy(.accessory)
    application.delegate = delegate
    withExtendedLifetime(delegate) { application.run() }
}
