import AppKit

// Never infer the selected chat from the app name, title or a thread update.
// Require a new route and a matching, successful, focused navigation span.
struct ChatVisit: Equatable {
    let id: String
    let time: Date
}

struct NavigationEvidence {
    private var route: (visit: ChatVisit, window: String, web: String)?
    private static let clock: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()
    // Nil means unrelated output. A relevant but incomplete event
    // invalidates any previously scheduled acknowledgement.
    enum Event { case invalidate, confirmed(ChatVisit) }
    mutating func consume(_ line: String, now: Date) -> Event? {
        let prefix = " info [electron-message-handler] "
        let body = line.dropFirst(24)
        let sync = body.hasPrefix(prefix + "IAB_LIFECYCLE received browser sidebar owner sync ")
        guard sync || (body.hasPrefix(prefix + "client.performance.span ") && body.contains(" name=thread_navigation ")) else { return nil }
        let previous = route
        route = nil
        guard let time = Self.clock.date(from: String(line.prefix(24))),
              (0...3).contains(now.timeIntervalSince(time)) else { return .invalidate }
        let fields = body.split(separator: " ")
        func value(_ key: String) -> String? {
            let matches = fields.filter { $0.hasPrefix(key + "=") }
            return matches.count == 1 ? String(matches[0].dropFirst(key.count + 1)) : nil
        }
        if sync {
            guard let id = value("conversationId"), UUID(uuidString: id) != nil,
                  value("ownerRoutePath") == "/local/" + id,
                  let window = value("windowId"), Int(window) != nil,
                  let web = value("originWebContentsId"), Int(web) != nil else { return .invalidate }
            // A span has no chat ID. Never attach the first chat's late
            // success to a second route in the same window.
            if let previous, previous.visit.id != id,
               time.timeIntervalSince(previous.visit.time) < 2.5 { return .invalidate }
            route = (ChatVisit(id: id, time: time), window, web)
            return .invalidate
        }
        guard let previous, value("rendererWindowId") == previous.window,
              value("rendererWebContentsId") == previous.web,
              value("rendererWindowAppearance") == "primary",
              value("rendererWindowFocused") == "true", value("rendererWindowVisible") == "true",
              value("timingQuality") == "foreground", value("backgroundDurationMs") == "0",
              value("outcome") == "success", body.contains("\"react_ready\":"),
              let duration = Double(value("wallDurationMs") ?? ""), duration >= 0 else { return .invalidate }
        let gap = time.timeIntervalSince(previous.visit.time) * 1000
        guard gap >= 0, gap < 2500, abs(gap - duration) < 160 else { return .invalidate }
        return .confirmed(previous.visit)
    }
}

@MainActor final class ForegroundReader: NSObject {
    private let model: Model
    private let directory: URL
    private let visible: (pid_t) -> CGWindowID?
    private var pid: pid_t = 0
    private var source, folder: DispatchSourceFileSystemObject?
    private var file: FileHandle?
    private var path: URL?
    private var remainder = Data()
    private var evidence = NavigationEvidence()
    private var pending: Task<Void, Never>?
    private var drainWork: DispatchWorkItem?
    private var generation = 0

    init(model: Model, directory: URL = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Logs/com.openai.codex"),
         visible: @escaping (pid_t) -> CGWindowID? = ForegroundReader.frontWindow) {
        self.model = model
        self.directory = directory
        self.visible = visible
    }

    nonisolated static func frontWindow(_ pid: pid_t) -> CGWindowID? {
        guard let app = NSWorkspace.shared.frontmostApplication, app.processIdentifier == pid,
              app.bundleIdentifier == "com.openai.codex", app.isActive, !app.isHidden,
              let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], 0) as? [[String:Any]] else { return nil }
        let normal = windows.filter { w in
            guard w[kCGWindowLayer as String] as? Int == 0,
                  let r = w[kCGWindowBounds as String] as? [String:CGFloat] else { return false }
            return (r["Width"] ?? 0) >= 300 && (r["Height"] ?? 0) >= 200
        }
        guard let first = normal.first, first[kCGWindowOwnerPID as String] as? pid_t == pid,
              normal.filter({ $0[kCGWindowOwnerPID as String] as? pid_t == pid }).count == 1,
              (first[kCGWindowAlpha as String] as? Double ?? 0) > 0.9 else { return nil }
        return first[kCGWindowNumber as String] as? CGWindowID
    }

    func start() {
        let center = NSWorkspace.shared.notificationCenter
        for event in [NSWorkspace.didActivateApplicationNotification, NSWorkspace.didWakeNotification,
                      NSWorkspace.screensDidWakeNotification, NSWorkspace.sessionDidBecomeActiveNotification] {
            center.addObserver(self, selector: #selector(activate), name: event, object: nil)
        }
        for event in [NSWorkspace.willSleepNotification, NSWorkspace.screensDidSleepNotification,
                      NSWorkspace.sessionDidResignActiveNotification] {
            center.addObserver(self, selector: #selector(stop), name: event, object: nil)
        }
        activate()
    }

    @objc private func activate() {
        guard let app = NSWorkspace.shared.frontmostApplication, app.bundleIdentifier == "com.openai.codex" else {
            if pid != 0 { stop() }
            return
        }
        watch(app.processIdentifier)
    }

    private func invalidate() {
        generation += 1
        pending?.cancel()
        pending = nil
    }
    @objc func stop() {
        invalidate()
        pid = 0
        drainWork?.cancel()
        drainWork = nil
        source?.cancel()
        folder?.cancel()
        source = nil
        folder = nil
        file = nil
        path = nil
        remainder.removeAll()
        evidence = NavigationEvidence()
    }

    private func watchDirectory(_ url: URL) {
        let fd = open(url.path, O_EVTONLY | O_CLOEXEC)
        guard fd >= 0 else { return }
        let watcher = DispatchSource.makeFileSystemObjectSource(fileDescriptor: fd, eventMask: [.write,.rename,.delete], queue: .main)
        watcher.setCancelHandler { close(fd) }
        watcher.setEventHandler { [weak self] in
            guard let self, self.pid != 0 else { return }
            self.folder?.cancel()
            self.folder = nil
            self.attach()
        }
        folder = watcher
        watcher.resume()
    }

    func watch(_ process: pid_t) {
        stop()
        pid = process
        attach()
    }

    private func attach() {
        guard pid != 0 else { return }
        let fm = FileManager.default
        let fmt = DateFormatter()
        fmt.locale = Locale(identifier: "en_US_POSIX")
        fmt.dateFormat = "yyyy/MM/dd"
        let today = directory.appendingPathComponent(fmt.string(from: Date()))
        if folder == nil {
            let year = today.deletingLastPathComponent().deletingLastPathComponent()
            let options = [today, today.deletingLastPathComponent(), year, directory]
            if let parent = options.first(where: { fm.fileExists(atPath:$0.path) }) { watchDirectory(parent) }
        }
        // The Electron main-process file may have been opened before midnight.
        let launch = NSRunningApplication(processIdentifier: pid)?.launchDate ?? Date()
        let days = Set([today, directory.appendingPathComponent(fmt.string(from: Date().addingTimeInterval(-86400))),
                        directory.appendingPathComponent(fmt.string(from: launch))])
        let files = days.flatMap { (try? fm.contentsOfDirectory(at: $0, includingPropertiesForKeys: [.contentModificationDateKey])) ?? [] }
            .filter { $0.lastPathComponent.hasPrefix("codex-desktop-") && $0.lastPathComponent.contains("-\(pid)-t0-") && $0.pathExtension == "log" }
        func modified(_ url: URL) -> Date { (try? url.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast }
        guard let url = files.max(by: { modified($0) < modified($1) }), url != path,
              let handle = try? FileHandle(forReadingFrom: url), (try? handle.seekToEnd()) != nil else { return }
        invalidate()
        source?.cancel()
        evidence = NavigationEvidence()
        remainder.removeAll()
        file = handle
        path = url
        let watcher = DispatchSource.makeFileSystemObjectSource(fileDescriptor: handle.fileDescriptor, eventMask: [.write,.rename,.delete,.revoke], queue: .main)
        watcher.setCancelHandler { try? handle.close() }
        watcher.setEventHandler { [weak self] in
            guard let self, self.file === handle, let flags = self.source?.data else { return }
            if !flags.intersection([.rename,.delete,.revoke]).isEmpty {
                self.watch(self.pid)
            } else if self.drainWork == nil {
                let work = DispatchWorkItem { [weak self] in self?.drainWork = nil; self?.drain() }
                self.drainWork = work
                DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(90), execute: work)
            }
        }
        source = watcher
        watcher.resume()
    }

    private func drain() {
        guard let file else { return }
        do {
            let bytes = try file.read(upToCount: 262144) ?? Data()
            if bytes.count == 262144 || remainder.count > 16384 {
                invalidate()
                evidence = NavigationEvidence()
                remainder.removeAll()
                _ = try file.seekToEnd()
                return
            }
            remainder.append(bytes)
            let now = Date()
            while let end = remainder.firstIndex(of: 10) {
                let line = remainder[..<end]
                defer { remainder.removeSubrange(...end) }
                guard line.count < 16384, line.range(of: Data(" [electron-message-handler] ".utf8)) != nil,
                      let event = evidence.consume(String(decoding: line, as: UTF8.self), now: now) else { continue }
                invalidate()
                if case let .confirmed(visit) = event, let window = visible(pid) {
                    schedule(visit, window)
                }
            }
        } catch { stop() }
    }

    private func schedule(_ visit: ChatVisit, _ window: CGWindowID) {
        let token = generation
        pending = Task { [weak self] in
            do {
                try await Task.sleep(for: .milliseconds(650))
                guard let self, generation == token, visible(pid) == window else { return }
                let state = try await model.api.decode("v1/core/state", as: MenuState.Envelope.self).state
                drain()
                let at = visit.time.timeIntervalSince1970 * 1000
                guard generation == token, visible(pid) == window, Date().timeIntervalSince(visit.time) < 5,
                      let since = state.attention.unreadSince?[visit.id], since > 0, since <= at else { return }
                let cursor = state.attention.completionCursors?[visit.id] ?? 0
                guard cursor <= at else { return }
                try await model.api.change(.read(visit.id, cursor, expectedSince: since))
                model.refresh(sessions: false)
            } catch { /* No evidence or no connection: leave unread. */ }
        }
    }
}
