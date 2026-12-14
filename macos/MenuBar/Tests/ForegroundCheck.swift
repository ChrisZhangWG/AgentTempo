import AppKit
@main struct VisitTest {
    @MainActor static func main() async throws {
        let args = CommandLine.arguments
        let port = Int(args[1])!
        precondition(port > 1024 && port != 4319)
        let model = Model(api: Service(port:port))
        let root = URL(fileURLWithPath: args[2])
        let id = args[3], other = args[4]
        let pid = pid_t(args[5])!
        let real = args.contains("--real")
        let fmt = DateFormatter()
        fmt.locale = Locale(identifier:"en_US_POSIX")
        fmt.dateFormat = "yyyy/MM/dd"
        let dir = root.appendingPathComponent(fmt.string(from: Date()))
        try FileManager.default.createDirectory(at:dir,withIntermediateDirectories:true)
        let path = dir.appendingPathComponent("codex-desktop-test-\(pid)-t0-i1-0.log")
        let clock = ISO8601DateFormatter()
        clock.formatOptions = [.withInternetDateTime,.withFractionalSeconds]
        func event(_ id:String, _ delay:Double = 0, _ extra:String = "") -> String {
            let t = Date().addingTimeInterval(delay)
            let header = " info [electron-message-handler] "
            return clock.string(from:t.addingTimeInterval(-0.12)) + header +
            "IAB_LIFECYCLE received browser sidebar owner sync browserTabId=null conversationId=\(id) originWebContentsId=1 ownerRoutePath=/local/\(id) windowId=1\n" +
            clock.string(from:t) + header +
            "client.performance.span backgroundDurationMs=0 marksMs={\"react_ready\":120} name=thread_navigation outcome=success rendererWebContentsId=1 rendererWindowAppearance=primary rendererWindowFocused=true rendererWindowId=1 rendererWindowVisible=true timingQuality=foreground wallDurationMs=120\(extra)\n"
        }
        func flags() async throws -> [String:Double] {
            try await model.api.decode("v1/core/state",as: MenuState.Envelope.self).state.attention.unreadSince ?? [:]
        }
        func pause(_ ms: Int = 990) async throws { try await Task.sleep(for:.milliseconds(ms)) }
        try event(other).write(to:path,atomically:true,encoding:.utf8)
        let f = try FileHandle(forWritingTo:path)
        defer { try? f.close() }
        try f.seekToEnd()
        func append(_ s:String) throws {try f.write(contentsOf:Data(s.utf8))}
        var visible:CGWindowID? = 17
        let reader = ForegroundReader(model:model,directory:root,visible:{actual in
            real ? ForegroundReader.frontWindow(actual) : visible
        })
        reader.watch(pid)
        let before = try await flags()
        precondition(before[id] != nil && before[other] != nil)
        if !real {
            for bad in ["rendererWindowFocused=true","rendererWindowVisible=true","timingQuality=foreground","outcome=success","rendererWindowId=1","rendererWebContentsId=1","windowId=1","rendererWindowAppearance=primary","ownerRoutePath=/local/\(id)","wallDurationMs=120"] {
                var parser = NavigationEvidence()
                for line in event(id).replacingOccurrences(of:bad,with:"bad").split(separator:"\n") {
                    if case .confirmed = parser.consume(String(line),now:Date()) {fatalError(bad)}
                }
            }
            let first = event(id).split(separator:"\n")
            let second = event(other).split(separator:"\n")
            var parser = NavigationEvidence()
            for line in [first[0],second[0],first[1],second[1]] {
                if case .confirmed = parser.consume(String(line),now:Date()) {fatalError("overlapping routes")}
            }
            print("PASS ambiguous overlapping navigations ignored")
            try append(event(id,-12))
            try await pause()
            var current = try await flags()
            precondition(current == before)
            print("PASS old records, mismatched route, rejected focus or window")
            visible = nil
            try append(event(other))
            try await pause()
            visible = 15
            try append(event(other))
            try await pause(300)
            visible = 16
            try await pause()
            current = try await flags()
            precondition(current == before)
            print("PASS background, minimized, window switch")
            try append(event(other))
            try await pause(280)
            try await model.api.change(.read(other,0,unread:true))
            try await pause()
            current = try await flags()
            precondition(current[other] != nil && current[other] != before[other])
            print("PASS newer unread preserved")
            try append(event(other))
            try await pause(280)
        } else {
            precondition(ForegroundReader.frontWindow(pid) != nil)
        }
        let pair = event(id)
        try append(String(pair.prefix(70)))
        try await pause(140)
        try append(String(pair.dropFirst(70)))
        try await pause(1100)
        let final = try await flags()
        print("cleared target",final[id] == nil,"kept other",final[other] != nil)
        guard final[id] == nil, final[other] != nil else { throw URLError(.cannotParseResponse) }
        reader.stop()
        print("PASS split log, rapid switch, only confirmed thread read")
    }
}
