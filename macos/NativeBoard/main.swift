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
        panel.onEscape = { [weak self] in
            guard let self else{return}
            if self.menuHistory != nil {self.backToMenu()} else {self.hide()}
        }
        model.showSessions = { [weak self] in self?.showMenuHistory() }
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
        model.onMenuChatOpen = { [weak self] in
            guard let self, self.panel.isVisible else { return }
            self.afterOpen?.cancel()
            self.afterOpen = nil
            // Keep the regular exit grace period and pin behavior when Codex takes focus.
            self.scheduleClose()
        }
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

    @objc private func woke() { update(); model.refresh() }
    @objc private func refreshIndicator() { update() }

    private static let bases = [false, true].map { menuIcon(strength: 0, waiting: $0) }
    private let menuPulse = MenuPulse()
    // Retain the original timer only as a fallback for unsupported status windows.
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
        renderIndicator(button, running: running, unread: online && counts[2] > 0,
                        reduceMotion: NSWorkspace.shared.accessibilityDisplayShouldReduceMotion)
        let description = online
            ? "AgentTempo, \(counts[0]) running, \(counts[1]) need you, \(counts[2]) unread"
            : "AgentTempo, " + model.connection
        button.setAccessibilityLabel(description)
        if button.toolTip != description {button.toolTip=description}
    }

    private func renderIndicator(_ button: NSStatusBarButton, running: Bool, unread: Bool, reduceMotion: Bool) {
        let animate = running && !reduceMotion
        let layered = animate && menuPulse.start(button)
        if !animate { menuPulse.stop() }
        if animate && !layered && pulse == nil {
            let timer = Timer(timeInterval: 0.16, target: self, selector: #selector(tick), userInfo: nil, repeats: true)
            timer.tolerance = 0.025
            RunLoop.main.add(timer, forMode: .common)
            pulse = timer
        } else if !animate || layered {
            pulse?.invalidate()
            pulse = nil
            phase = 0
        }
        let icon = layered ? Self.bases[waiting ? 1 : 0] : running ? Self.frames[waiting ? 1 : 0][animate ? abs(8 - phase) : 3]
            : waiting ? Self.waitingIcon : unread ? Self.unreadIcon : Self.idleIcon
        if button.image !== icon { button.image = icon }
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
        // AppKit may create a replica after the display notification.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) { [weak self] in self?.update() }
    }

    private func installHover() {
        updateScreens()
        if let button = item.button {
            button.addTrackingArea(NSTrackingArea(rect: .zero,
                options: [.activeAlways, .mouseEnteredAndExited, .inVisibleRect],
                owner: self, userInfo: ["tempoButton": true]))
        }
        localMonitor = NSEvent.addLocalMonitorForEvents(matching: [.mouseMoved, .leftMouseDown, .rightMouseDown, .keyDown]) { [weak self] event in
            if event.type == .keyDown {
                if let self,event.window === self.panel,event.keyCode==3,
                   event.modifierFlags.intersection([.command,.shift,.option,.control]) == [.command,.shift] {
                    self.showMenuHistory();return nil
                }
                if event.keyCode == 53, let self, self.drag.chat != nil {
                    self.drag.cancelled = true
                    self.drag.chat = nil
                    return nil
                }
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

    private var hoverPoint: NSPoint {
        #if LAB_TEST
        if let testPointer { return testPointer }
        #endif
        return NSEvent.mouseLocation
    }

    private func trackPointer() {
        let point = hoverPoint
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
        #if LAB_TEST
        if let testFrame { return testFrame.contains(point) ? testFrame : nil }
        #endif
        // WindowServer may expose a screen-wide host instead of the item.
        // Use our single status item's AppKit window and its display replicas.
        guard let main = item.button?.window else { return nil }
        for window in [main] + NSApp.windows where type(of: window) == type(of: main)
            && window.level == main.level && window.isVisible {
            let frame = window.frame
            guard frame.contains(point), abs(frame.width - main.frame.width) <= 1,
                  let screen = window.screen, frame.width < screen.frame.width,
                  frame.minX > screen.frame.minX, frame.maxY >= screen.frame.maxY - 1
            else { continue } // Ignore parked replicas at the display origin.
            return frame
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
            guard let frame = self.statusFrame(at: self.hoverPoint),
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
                  let frame = self.statusFrame(at: self.hoverPoint),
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
        if event.trackingArea?.userInfo?["tempoButton"] != nil { trackPointer(); return }
        closing?.cancel()
        closing = nil
        pointerOnButton = false
    }

    @objc(mouseExited:) func mouseExited(with event: NSEvent) {
        if event.trackingArea?.userInfo?["tempoButton"] != nil { trackPointer(); return }
        opening?.cancel()
        opening = nil
        scheduleClose()
    }

    private func scheduleClose() {
        guard menuHistory==nil else{return}
        closing?.cancel()
        let task = DispatchWorkItem { [weak self] in
            guard let self else { return }
            self.closing = nil
            #if LAB_TEST
            let point = self.testPointer ?? NSEvent.mouseLocation
            #else
            let point = NSEvent.mouseLocation
            #endif
            guard self.drag.chat == nil, !self.model.locked, self.panel.isVisible,
                  !self.panel.frame.contains(point), self.hoverFrame?.contains(point) != true else { return }
            self.hide()
        }
        closing = task
        let delay = drag.peek == nil ? 0.34 : ProjectDrag.peekGrace
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: task)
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

    private var menuHistory:SessionLibrary?
    private var menuHost:NSHostingView<MenuPanel>?
    private func showMenuHistory(){
        guard menuHistory==nil,drag.project==nil,panel.isVisible,
              let host=panel.contentView as? NSHostingView<MenuPanel> else{return}
        closing?.cancel();closing=nil
        let library=SessionLibrary(model:model)
        menuHistory=library;menuHost=host
        library.onBack={ [weak self] in self?.backToMenu() }
        let surface=NSView(frame:host.bounds)
        surface.wantsLayer=true
        surface.layer?.backgroundColor=NSColor(white:0.101,alpha:1).cgColor
        surface.layer?.cornerRadius=16
        surface.layer?.borderWidth=1
        surface.layer?.borderColor=NSColor.white.withAlphaComponent(0.17).cgColor
        surface.layer?.masksToBounds=true
        let view=library.content
        view.setFrameOrigin(NSPoint(x:floor((surface.bounds.width-view.frame.width)/2),y:floor((surface.bounds.height-view.frame.height)/2)))
        surface.addSubview(view)
        panel.contentView=surface
        panel.makeKey()
        panel.makeFirstResponder(library.search)
    }
    private func backToMenu(){
        guard let host=menuHost else{return}
        menuHistory?.stop()
        panel.contentView=host
        menuHistory=nil;menuHost=nil
    }

    private var releasePanel: Task<Void, Never>?
    #if LAB_TEST
    func checkIndicator() -> Bool {
        guard let b=item.button else{return false}
        defer { update() }
        for marker in [false,true] {
            waiting=marker
            renderIndicator(b,running:true,unread:false,reduceMotion:false)
            guard b.image === Self.bases[marker ? 1:0] && pulse == nil ||
                    (pulse?.isValid == true && b.image === Self.frames[marker ? 1:0][8]) else{return false}
            renderIndicator(b,running:true,unread:false,reduceMotion:true)
            guard b.image === Self.frames[marker ? 1:0][3],pulse==nil else{return false}
            renderIndicator(b,running:false,unread:true,reduceMotion:false)
            guard b.image === (marker ? Self.waitingIcon : Self.unreadIcon) else{return false}
        }
        waiting=false
        renderIndicator(b,running:false,unread:false,reduceMotion:false)
        return b.image === Self.idleIcon && pulse==nil
    }
    func checkMenuOnly(_ query:String,_ expected:String) async -> Bool {
        guard !desktop.isOpen,!model.fullBoard,let screen=NSScreen.screens.first(where:{$0.localizedName.contains("Built-in")}) ?? NSScreen.main else{return false}
        defer{hide()}
        model.query=query
        preparePanel(screen,center:screen.visibleFrame.midX)
        panel.orderFrontRegardless()
        showMenuHistory()
        guard let view=menuHistory else{return false}
        for _ in 0..<80 {
            if !view.rows.isEmpty {break}
            try? await Task.sleep(for:.milliseconds(50))
        }
        let valid=view.rows.contains{$0.id==expected && $0.ms==1797157200000} &&
            view.rows.map(\.ms)==view.rows.map(\.ms).sorted(by:>)
        panel.cancelOperation(nil)
        return valid && menuHistory==nil && panel.isVisible && !desktop.isOpen
    }
    func checkMenuSearch(_ row:Session,_ target:Project,_ second:Model) async -> Bool {
        guard let screen=NSScreen.screens.first(where:{$0.localizedName.contains("Built-in")}) ?? NSScreen.main else{return false}
        let old=model.openChat
        var links=[URL]()
        model.openChat={links.append($0);return true}
        defer {model.openChat=old;hide()}
        panel.ignoresMouseEvents=true;panel.level=NSWindow.Level(rawValue:-2)
        model.query=row.name
        preparePanel(screen,center:screen.visibleFrame.midX)
        panel.orderFrontRegardless()
        try? await Task.sleep(for:.milliseconds(350))
        func clickSearch(){
            for type in [NSEvent.EventType.leftMouseDown,.leftMouseUp] {
                if let e=NSEvent.mouseEvent(with:type,location:NSPoint(x:545,y:panel.frame.height-25),modifierFlags:[],timestamp:ProcessInfo.processInfo.systemUptime,windowNumber:panel.windowNumber,context:nil,eventNumber:1,clickCount:1,pressure:1){panel.sendEvent(e)}
            }
        }
        clickSearch()
        try? await Task.sleep(for:.milliseconds(400))
        guard let library=menuHistory,library.search.stringValue==row.name,
              library.modes.numberOfItems==4,let index=library.rows.firstIndex(where:{$0.id==row.id}) else{print("FAIL menu search field");return false}
        if let host=panel.contentView,let rep=host.bitmapImageRepForCachingDisplay(in:host.bounds){
            host.cacheDisplay(in:host.bounds,to:rep)
            try? rep.representation(using:.png,properties:[:])?.write(to:Bundle.main.bundleURL.appendingPathComponent("menu-search.png"))
        }
        library.table.selectRowIndexes([index],byExtendingSelection:false)
        scheduleClose()
        try? await Task.sleep(for:.milliseconds(425))
        guard panel.isVisible,let menu=library.add.menu else{return false}
        library.menuNeedsUpdate(menu)
        guard let pos=menu.items.firstIndex(where:{$0.representedObject as? String==target.id}) else{return false}
        menu.performActionForItem(at:pos)
        for _ in 0..<80 {
            if model.projects.first(where:{$0.id==target.id})?.sessions.contains(where:{$0.id==row.id})==true && second.focus==model.focus {break}
            try? await Task.sleep(for:.milliseconds(50))
        }
        guard library.status.stringValue=="Added to "+target.name,second.focus==model.focus,panel.isVisible else{print("FAIL menu add");return false}
        library.dismiss()
        guard panel.contentView is NSHostingView<MenuPanel>,model.query==row.name else{return false}
        try? await Task.sleep(for:.milliseconds(200))
        clickSearch()
        try? await Task.sleep(for:.milliseconds(350))
        guard let again=menuHistory,let idx=again.rows.firstIndex(where:{$0.id==row.id}) else{print("FAIL menu reopen");return false}
        again.table.selectRowIndexes([idx],byExtendingSelection:false)
        again.confirm()
        try? await Task.sleep(for:.milliseconds(380))
        return links.first?.lastPathComponent==row.id && links.count==1 && !panel.isVisible && menuHistory==nil
    }
    private var testPointer:NSPoint?
    private var testFrame:NSRect?
    func checkButtonHover() async -> Bool {
        guard let screen=NSScreen.screens.first(where:{$0.localizedName.contains("Built-in")}) ?? NSScreen.main else{return false}
        defer { testPointer=nil;testFrame=nil;item.isVisible=false;hide() }
        item.isVisible=true
        updateScreens()
        try? await Task.sleep(for:.milliseconds(450))
        guard let actual=item.button?.window?.frame,
              statusFrame(at:NSPoint(x:actual.midX,y:actual.midY))==actual,
              statusFrame(at:NSPoint(x:actual.maxX+8,y:actual.midY))==nil else {print("FAIL item frame",item.button?.window?.frame as Any);return false}
        print("PASS native status item bounds and adjacent miss")
        item.isVisible=false
        let frame=NSRect(x:screen.frame.maxX-420,y:screen.frame.maxY-30,width:80,height:30)
        testFrame=frame
        testPointer=NSPoint(x:frame.midX,y:frame.midY)
        trackPointer()
        try? await Task.sleep(for:.milliseconds(60))
        testPointer=NSPoint(x:frame.midX,y:frame.minY-80)
        trackPointer()
        try? await Task.sleep(for:.milliseconds(240))
        guard !panel.isVisible else{return false}
        testPointer=NSPoint(x:frame.midX,y:frame.midY)
        trackPointer()
        try? await Task.sleep(for:.milliseconds(400))
        return panel.isVisible && panel.screen==screen
    }
    func checkMenuSwitch() async -> Bool {
        guard let screen=NSScreen.screens.first(where:{$0.localizedName.contains("Built-in")}) ?? NSScreen.main else{return false}
        let prior=model.projects,old=model.openChat
        var links=[URL]()
        let rows=(1...6).map{Session(id:UUID().uuidString,name:"Demo chat "+String($0),host:nil,state:"completed",completed:0,task:"Sample",pinned:$0 == 4,unreadSince:nil)}
        // The event stream can refresh the fixture during pointer dwell checks.
        model.usingDemoRows=true
        defer{model.usingDemoRows=false}
        model.projects=[Project(id:"demo",name:"Sample",deck:false,sessions:rows),Project(id:"one",name:"Single",deck:false,sessions:[rows[0]])]
        model.openChat={links.append($0);return true}
        defer{testPointer=nil;model.projects=prior;model.openChat=old;model.collapsedMenuProjects=[];hide()}
        preparePanel(screen,center:screen.visibleFrame.midX)
        panel.orderFrontRegardless()
        try? await Task.sleep(for:.milliseconds(400))
        func click(_ rect:CGRect,_ y:CGFloat) async {
            let pt=NSPoint(x:rect.minX+92,y:panel.frame.height-rect.minY-y)
            testPointer=panel.convertPoint(toScreen:pt)
            panel.contentView?.layoutSubtreeIfNeeded()
            for type in [NSEvent.EventType.mouseMoved,.leftMouseDown,.leftMouseUp] {
                if type == .leftMouseDown { try? await Task.sleep(for:.milliseconds(80)) }
                if type == .leftMouseUp { try? await Task.sleep(for:.milliseconds(55)) }
                if let e=NSEvent.mouseEvent(with:type,location:pt,modifierFlags:[],timestamp:ProcessInfo.processInfo.systemUptime,windowNumber:panel.windowNumber,context:nil,eventNumber:Int(ProcessInfo.processInfo.systemUptime*1000)%30000,clickCount:type == .mouseMoved ? 0:1,pressure:type == .leftMouseDown ? 1:0){panel.sendEvent(e)}
            }
        }
        guard let card=drag.cards["demo"],let small=drag.cards["one"],card.height>290 else{print("FAIL expanded",drag.cards);return false}
        print("PASS all six menu chats visible")
        func sendRow(_ type:NSEvent.EventType, _ rect:CGRect,_ y:CGFloat) {
            let pt=NSPoint(x:rect.minX+110,y:panel.frame.height-rect.minY-y)
            testPointer=panel.convertPoint(toScreen:pt)
            if let event=NSEvent.mouseEvent(with:type,location:pt,modifierFlags:[],timestamp:ProcessInfo.processInfo.systemUptime,windowNumber:panel.windowNumber,context:nil,eventNumber:1,clickCount:1,pressure:1) {
                panel.sendEvent(event)
            }
        }
        sendRow(.leftMouseDown,card,96)
        sendRow(.leftMouseDragged,card,115)
        sendRow(.leftMouseDragged,card,155)
        try? await Task.sleep(for:.milliseconds(90))
        try? await Task.sleep(for:.milliseconds(120))
        guard let lift=drag.chat, lift.drop?.shift?.offset(2) == -1, drag.cards["demo"] == card,
              abs(lift.origin.y-(card.minY+32+44+59))<2 else { print("FAIL menu grab",drag.chat?.origin.y ?? -1,card.minY);return false }
        if let host=panel.contentView,let rep=host.bitmapImageRepForCachingDisplay(in:host.bounds) {
            host.cacheDisplay(in:host.bounds,to:rep)
            try? rep.representation(using:.png,properties:[:])?.write(to:Bundle.main.bundleURL.appendingPathComponent("drag.png"))
        }
        print("PASS menu chat gap keeps the grab point and project frame")
        let reordered = drag.chat?.source.chat == rows[1].id && drag.chat?.drop?.before == rows[3].id
        sendRow(.leftMouseDragged,small,65)
        let moved = drag.chat?.drop?.project == "one"
        sendRow(.leftMouseDragged,card,-10)
        sendRow(.leftMouseUp,card,-10)
        try? await Task.sleep(for:.milliseconds(150))
        guard reordered,moved,drag.chat==nil,links.isEmpty else { print("FAIL menu row drag",reordered,moved,links.count);return false }
        print("PASS menu row drag, cross-card target, outside cancellation without opening Codex")
        await click(card,52)
        try? await Task.sleep(for:.milliseconds(450))
        await click(card,96)
        try? await Task.sleep(for:.milliseconds(450))
        guard panel.isVisible,links.map(\.lastPathComponent)==[rows[0].id,rows[1].id] else{print("FAIL switch",links,panel.isVisible);return false}
        print("PASS two single clicks switch exact chats and keep menu open")
        await click(card,13)
        try? await Task.sleep(for:.milliseconds(230))
        guard model.collapsedMenuProjects.contains("demo"),drag.cards["demo"]?.height==91 else{print("FAIL collapse",drag.cards);return false}
        await click(card,52)
        try? await Task.sleep(for:.milliseconds(200))
        guard links.last?.lastPathComponent==rows[3].id else{print("FAIL stack top",links);return false}
        print("PASS folded stack keeps pinned chat")
        func hover(_ pt:CGPoint) {
            drag.hoverStack(pt,items:model.focus,folded:model.collapsedMenuProjects)
        }
        for x in [card.minX+42,card.midX,card.maxX-37,card.maxX-12] {
            hover(CGPoint(x:x,y:card.minY+13))
            guard drag.peek==nil else{return false}
        }
        print("PASS collapsed project title, plus and chevron never trigger preview")
        hover(CGPoint(x:card.midX,y:card.minY+52))
        try? await Task.sleep(for:.milliseconds(220))
        guard drag.peek=="demo",let frame=drag.previewFrame(model.focus[0]),drag.cards["demo"]?.height==91,
              drag.cards["one"]==small else{print("FAIL peek",drag.cards,drag.board);return false}
        hover(CGPoint(x:frame.midX,y:frame.minY+184))
        await click(frame,184)
        try? await Task.sleep(for:.milliseconds(220))
        guard links.last?.lastPathComponent==rows[3].id,links.count==4 else{print("FAIL peek click",links,frame);return false}
        let outside = CGPoint(x:small.midX,y:small.minY+13)
        hover(outside)
        try? await Task.sleep(for:.milliseconds(350))
        guard drag.peek=="demo" else{print("FAIL early fold");return false}
        hover(CGPoint(x:frame.midX,y:frame.minY+184))
        try? await Task.sleep(for:.milliseconds(300))
        guard drag.peek=="demo" else{print("FAIL reentry");return false}
        print("PASS returning to preview cancels delayed fold")
        drag.leaveStack()
        try? await Task.sleep(for:.milliseconds(400))
        guard drag.peek=="demo" else{return false}
        hover(outside)
        try? await Task.sleep(for:.milliseconds(210))
        guard drag.peek==nil else{print("FAIL delayed fold");return false}
        print("PASS preview folds after 500 ms despite continued outside movement")
        print("PASS hover overlay supports clicks without reflow and dismisses")
        try? await Task.sleep(for:.milliseconds(120))
        await click(small,13)
        try? await Task.sleep(for:.milliseconds(420))
        guard model.collapsedMenuProjects.contains("one"),drag.cards["one"]?.height==small.height else{print("FAIL single",panel.isVisible,drag.peek as Any,model.collapsedMenuProjects);return false;}
        await click(card,13)
        try? await Task.sleep(for:.milliseconds(420))
        guard drag.cards["demo"]?.height==card.height,model.collapsedMenuProjects==["one"] else{print("FAIL restore",drag.cards,model.collapsedMenuProjects);return false;}
        print("PASS independent menu collapse, single-row visibility, expand all")
        model.collapsedMenuProjects.insert("demo")
        let fresh = Session(id:rows[0].id,name:"New result",host:nil,state:"unread",completed:1,task:"Sample",pinned:false,unreadSince:1)
        guard Activity.toolbar.allSatisfy({model.count($0)==0}) else {print("FAIL read-only toolbar");return false}
        model.projects=[Project(id:"demo",name:"Sample",deck:false,sessions:[fresh]+Array(rows.dropFirst())),Project(id:"one",name:"Single",deck:false,sessions:[fresh])]
        model.locateMenu(.unread)
        try? await Task.sleep(for:.milliseconds(160))
        guard model.searchTerm.isEmpty,model.count(.unread)==1,model.menuSpot?.matches.count==2,
              model.menuSpot?.matches.allSatisfy({$0.chat==fresh.id})==true,
              model.foldedMenu.isEmpty,drag.cards["demo"]?.height==card.height,
              model.collapsedMenuProjects==["demo","one"] else{print("FAIL locate");return false}
        print("PASS in-place menu highlight expands folded cards without changing preferences")
        try? await Task.sleep(for:.milliseconds(2000))
        guard model.menuSpot==nil else{return false}
        print("PASS transient menu highlight clears")
        let tail=Session(id:UUID().uuidString,name:"Bottom",host:nil,state:"running",completed:0,task:"",pinned:false,unreadSince:nil)
        let extra=(0..<12).map{Session(id:UUID().uuidString,name:"Extra "+String($0),host:nil,state:"completed",completed:0,task:"",pinned:false,unreadSince:nil)}
        model.projects=[Project(id:"demo",name:"Sample",deck:false,sessions:rows+extra+[tail])]
        model.closeMenuSpotlight()
        try? await Task.sleep(for:.milliseconds(300))
        model.locateMenu(.running)
        try? await Task.sleep(for:.milliseconds(520))
        guard let expanded=drag.cards["demo"],drag.board.contains(CGPoint(x:expanded.midX,y:expanded.maxY-24)),
              model.menuSpot?.target.chat==tail.id else{print("FAIL offscreen locate",drag.cards,drag.board,model.menuOffset);return false}
        print("PASS offscreen menu match scrolls into view after unfolding")
        if let host=panel.contentView,let rep=host.bitmapImageRepForCachingDisplay(in:host.bounds) {
            host.cacheDisplay(in:host.bounds,to:rep)
            try? rep.representation(using:.png,properties:[:])?.write(to:Bundle.main.bundleURL.appendingPathComponent("locate.png"))
        }
        model.menuOffset=0
        model.closeMenuSpotlight()
        let pasteboard=NSPasteboard.withUniqueName()
        defer{pasteboard.releaseGlobally()}
        SessionRow.copyID(rows[1].id,to:pasteboard)
        guard pasteboard.string(forType:.string)==rows[1].id else{return false}
        print("PASS copy plain chat ID")
        testPointer=NSPoint(x:panel.frame.minX-12,y:panel.frame.minY-12)
        scheduleClose()
        try? await Task.sleep(for:.milliseconds(450))
        return !panel.isVisible
    }
    func checkMenuDot() async -> Bool {
        guard let screen=NSScreen.screens.first(where:{$0.localizedName.contains("Built-in")}) ?? NSScreen.main else{return false}
        let old=model.openChat
        let original=model.focus
        var urls=[URL]()
        model.openChat={urls.append($0);return true}
        defer {model.openChat=old;hide()}
        panel.ignoresMouseEvents=true
        panel.level=NSWindow.Level(rawValue:-2)
        preparePanel(screen,center:screen.visibleFrame.midX)
        panel.orderFrontRegardless()
        try? await Task.sleep(for:.milliseconds(450))
        guard let host=panel.contentView,let rep=host.bitmapImageRepForCachingDisplay(in:host.bounds) else{return false}
        host.cacheDisplay(in:host.bounds,to:rep)
        try? rep.representation(using:.png,properties:[:])?.write(to:Bundle.main.bundleURL.appendingPathComponent("menu.png"))
        for type in [NSEvent.EventType.leftMouseDown,.leftMouseUp] {
            guard let e=NSEvent.mouseEvent(with:type,location:NSPoint(x:host.bounds.maxX-57,y:16),modifierFlags:[],timestamp:ProcessInfo.processInfo.systemUptime,windowNumber:panel.windowNumber,context:nil,eventNumber:1,clickCount:1,pressure:1) else{return false}
            panel.sendEvent(e)
        }
        try? await Task.sleep(for:.milliseconds(100))
        guard model.feedback == .loading else{return false}
        for _ in 0..<40 where model.feedback == .loading {try? await Task.sleep(for:.milliseconds(50))}
        guard model.feedback == .updated || model.feedback == .localOnly else{return false}
        try? await Task.sleep(for:.milliseconds(120))
        host.cacheDisplay(in:host.bounds,to:rep)
        try? rep.representation(using:.png,properties:[:])?.write(to:Bundle.main.bundleURL.appendingPathComponent("menu-refresh.png"))
        print("PASS menu refresh click and result")
        for type in [NSEvent.EventType.leftMouseDown,.leftMouseUp] {
            guard let e=NSEvent.mouseEvent(with:type,location:NSPoint(x:host.bounds.midX,y:16),modifierFlags:[],timestamp:ProcessInfo.processInfo.systemUptime,windowNumber:panel.windowNumber,context:nil,eventNumber:1,clickCount:1,pressure:1) else{return false}
            panel.sendEvent(e)
        }
        try? await Task.sleep(for:.milliseconds(150))
        return urls.map(\.absoluteString)==["codex://dots"] && !panel.isVisible && model.focus==original
    }
    #endif
    private func mountPanel() {
        guard menuHistory==nil else{return}
        releasePanel?.cancel()
        releasePanel = nil
        let id=DotPortrait.selectedID()
        if model.menuDot?.id != id {model.menuDot=DotPortrait(id)}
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
            do { try await Task.sleep(for: .seconds(4)) } catch { return }
            guard let self, !panel.isVisible else { return }
            panel.contentView = nil
            model.menuDot = nil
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
        if !panel.isVisible {
            model.menuPresented=true
            model.showArrivals()
            model.checkFolders()
            if !Runtime.isolated { model.refresh() }
        }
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
        backToMenu()
        retirePanel()
        panel.alphaValue = 1
        if let mouseMonitor { NSEvent.removeMonitor(mouseMonitor); self.mouseMonitor = nil }
        model.locked = false
        model.closeMenuSpotlight()
        model.resetSearch()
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
