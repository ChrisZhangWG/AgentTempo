import AppKit
import WebKit

/// Intercept only title-bar background presses before WebKit starts a
/// selection. Let AppKit own the drag, including crossing display boundaries.
private final class BoardWindow: NSWindow, WKScriptMessageHandler {
    weak var menuModel: Model?
    private var barSize = NSSize.zero
    private var controls = [NSRect]()

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame else { return }
        if message.name == "openUnread" {
            // Acknowledge exactly the result visible when the board link was activated.
            guard let model = menuModel, let data = message.body as? [String: Any],
                  let raw = data["url"] as? String, let url = URL(string: raw),
                  url.scheme == "codex", url.host == "threads", url.pathComponents.count == 2,
                  let since = data["since"] as? Double, since > 0,
                  let completed = data["completed"] as? Double,
                  model.openChat(url) else { return }
            model.apply(.read(url.lastPathComponent, completed, expectedSince: since))
            return
        }
        guard let rows = message.body as? [[Double]],
              let size = rows.first, size.count == 2 else { return }
        barSize = NSSize(width: size[0], height: min(80, size[1]))
        controls = rows.dropFirst().compactMap { row in
            guard row.count == 4 else { return nil }
            return NSRect(x: row[0], y: row[1], width: row[2], height: row[3])
        }
    }

    override func sendEvent(_ event: NSEvent) {
        if event.type == .leftMouseDown, !styleMask.contains(.fullScreen),
           let view = contentView, abs(view.bounds.width - barSize.width) < 2 {
            let p = event.locationInWindow
            let point = NSPoint(x: p.x, y: frame.height - p.y)
            let inHeader = point.y >= 4 && point.y < barSize.height && point.x >= 5 && point.x < frame.width - 5
            let inLights = point.x < 78 && point.y < 30
            if inHeader && !inLights && !controls.contains(where: { $0.contains(point) }) {
                makeKeyAndOrderFront(nil)
                if event.clickCount == 2 { performZoom(nil) }
                else { performDrag(with: event) }
                return
            }
        }
        super.sendEvent(event)
    }
}

/// Lifetime of the full board. The menu model never owns a web view.
@MainActor final class Desktop: NSObject, NSWindowDelegate, WKNavigationDelegate {
    private var window: NSWindow?
    private var web: WKWebView?
    private let model: Model
    init(model: Model) { self.model = model }
    private var checking = false
    // Board.html already includes the desktop class. Hand WebKit the mapped
    // UTF-8 bytes without scanning and copying the bundle as a Swift string.
    private var html: Data? {
        guard let file = Bundle.main.url(forResource: "Board", withExtension: "html") else { return nil }
        return try? Data(contentsOf: file, options: .mappedIfSafe)
    }
    // The existing adapter trusts this local origin. The document, code and
    // fonts come from the signed bundle, not from a browser or Vite.
    private let origin = URL(string: "http://127.0.0.1:3000/")!

    func showBoard() {
        web?.evaluateJavaScript("window.dispatchEvent(new Event('at-board'))")
        show()
    }

    func show() {
        if window == nil {
            guard let html else {
                let alert = NSAlert()
                alert.messageText = "AgentTempo could not load Board.html"
                alert.informativeText = "Reinstall the app to restore its interface. Your local board is unaffected."
                alert.runModal()
                return
            }
            let screen = NSScreen.screens.first { $0.localizedName.contains("Built-in") } ?? NSScreen.main!
            var area = screen.visibleFrame.insetBy(dx: 18, dy: 16)
            area.size.height = min(area.height, screen.frame.maxY - area.minY - 40)
            let saved = NSRectFromString(UserDefaults.standard.string(forKey: "BoardFrame") ?? "")
            let rect = NSRect(x: area.midX - min(1400, area.width)/2, y: area.midY - min(920, area.height)/2,
                              width: min(1400, area.width), height: min(920, area.height))
            let win = BoardWindow(contentRect: rect, styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                               backing: .buffered, defer: false, screen: nil)
            win.isReleasedWhenClosed = false
            win.isRestorable = false
            win.title = "AgentTempo"
            win.titleVisibility = .hidden
            win.titlebarAppearsTransparent = true
            win.titlebarSeparatorStyle = .none
            win.minSize = NSSize(width: min(960, area.width), height: 530)
            // AppKit autosave can translate a negative display origin to the
            // primary screen. Restore only a frame that fits this display.
            if !saved.isEmpty && screen.visibleFrame.contains(saved) {
                win.setFrame(saved, display: false)
            } else {
                win.setFrame(rect, display: false)
            }
            win.delegate = self
            let config = WKWebViewConfiguration()
            win.menuModel = model
            config.userContentController.add(win, name: "openUnread")
            config.userContentController.add(win, name: "titlebar")
            config.userContentController.addScriptMessageHandler(ReaderBridge(), contentWorld: .page, name: "reader")
            config.mediaTypesRequiringUserActionForPlayback = []
            let view = WKWebView(frame: .zero, configuration: config)
            view.navigationDelegate = self
            view.allowsLinkPreview = false
            view.allowsBackForwardNavigationGestures = false
            win.contentView = view
            window = win
            web = view
            view.load(html, mimeType: "text/html", characterEncodingName: "utf-8", baseURL: origin)
        }
        if NSApp.activationPolicy() != .regular { NSApp.setActivationPolicy(.regular) }
        NSApp.activate(ignoringOtherApps: true)
        window?.deminiaturize(nil)
        window?.makeKeyAndOrderFront(nil)
        window?.makeFirstResponder(web)
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { decisionHandler(.cancel); return }
        if url.scheme == "codex", webView.url == origin {
            NSWorkspace.shared.open(url)
        } else if url.scheme == "http", url.host == "127.0.0.1", url.port == 4319,
                  url.path.hasPrefix("/self-tools"), action.navigationType == .linkActivated {
            NSWorkspace.shared.open(url)
        } else if url.absoluteString == "about:blank" || (url.absoluteString == "about:srcdoc" && action.targetFrame?.isMainFrame == false) || (url == origin && action.navigationType == .other) {
            decisionHandler(.allow)
            return
        } else if action.navigationType == .reload {
            reloadBoard()
        }
        decisionHandler(.cancel)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        if let html { webView.load(html, mimeType: "text/html", characterEncodingName: "utf-8", baseURL: origin) }
    }

    // Consult the same pending-write guard as the browser before tearing down
    // the renderer. Never discard a write when the local service is unavailable.
    func whenSaved(_ done: @escaping (Bool) -> Void) {
        guard let web else { done(true); return }
        guard !checking else { done(false); return }
        checking = true
        web.evaluateJavaScript("window.dispatchEvent(new Event('beforeunload', {cancelable:true}))") { [weak self] result, error in
            guard let self else { return }
            self.checking = false
            if result as? Bool == true { done(true); return }
            let alert = NSAlert()
            alert.messageText = "Keep AgentTempo open"
            alert.informativeText = error == nil ? "Changes are still being saved. Try again when the board shows Saved on this Mac." : "The workspace save status could not be checked."
            alert.runModal()
            done(false)
        }
    }

    @objc func findProject() {
        web?.evaluateJavaScript("window.dispatchEvent(new Event('at-board'));window.dispatchEvent(new Event('agenttempo-find-project'))")
    }

    @objc func reloadBoard() {
        whenSaved { [weak self] saved in
            if saved, let self, let html = self.html { self.web?.load(html, mimeType: "text/html", characterEncodingName: "utf-8", baseURL: self.origin) }
        }
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        whenSaved { saved in if saved { sender.close() } }
        return false
    }

    func windowWillClose(_ notification: Notification) {
        if let window, !window.styleMask.contains(.fullScreen) {
            UserDefaults.standard.set(NSStringFromRect(window.frame), forKey: "BoardFrame")
        }
        web?.configuration.userContentController.removeScriptMessageHandler(forName: "openUnread")
        web?.configuration.userContentController.removeScriptMessageHandler(forName: "titlebar")
        web?.navigationDelegate = nil
        web?.stopLoading()
        window?.delegate = nil
        window?.contentView = nil
        web = nil
        window = nil
        // Let AppKit drain the closing window and its layers before trimming.
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in
            if self?.window == nil { malloc_zone_pressure_relief(nil, 0) }
        }
        NSApp.setActivationPolicy(.accessory)
    }

    var isOpen: Bool { window != nil }

    func installMenus() {
        let bar = NSMenu()
        func submenu(_ title: String) -> NSMenu {
            let menu = NSMenu(title: title)
            bar.addItem(withTitle: title, action: nil, keyEquivalent: "").submenu = menu
            return menu
        }
        let app = submenu("AgentTempo")
        app.addItem(withTitle: "Hide AgentTempo", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        app.addItem(withTitle: "Quit AgentTempo", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let file = submenu("File")
        file.addItem(withTitle: "Close Board", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        let edit = submenu("Edit")
        for (name, action, key) in [("Undo","undo:","z"),("Redo","redo:","Z"),("Cut","cut:","x"),("Copy","copy:","c"),("Paste","paste:","v"),("Select All","selectAll:","a")] {
            edit.addItem(withTitle: name, action: Selector(action), keyEquivalent: key)
        }
        edit.addItem(withTitle: "Find Project…", action: #selector(findProject), keyEquivalent: "f").target = self
        let view = submenu("View")
        view.addItem(withTitle: "Reload Board", action: #selector(reloadBoard), keyEquivalent: "r").target = self
        let windows = submenu("Window")
        windows.addItem(withTitle: "Minimize", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        windows.addItem(withTitle: "Zoom", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
        NSApp.windowsMenu = windows
        NSApp.mainMenu = bar
    }
}
