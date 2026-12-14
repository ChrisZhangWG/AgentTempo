import Foundation

@main struct ReadSync {
    @MainActor static func main() async throws {
        let port = Int(CommandLine.arguments[1])!
        precondition(port > 1024 && port != 4319)
        let model = Model(api: Service(port: port))
        if CommandLine.arguments.contains("--chat") {
            let result = try await model.api.decode("v1/core/state", as: MenuState.Envelope.self)
            model.projects = try Board.parse(result.state, JSONDecoder().decode(MenuIndex.self, from: Data("{}".utf8))).projects
            model.checkFolders()
            for _ in 0..<100 where model.availability.isEmpty { try await Task.sleep(for: .milliseconds(25)) }
            var opens = 0
            model.openChat = { url in
                precondition(url.absoluteString == "codex://threads/11111111-1111-4111-8111-111111111111")
                opens += 1
                return opens == 2
            }
            var closed = false
            model.onOpen = { closed = true }
            for attempt in 1...2 {
                model.newChat("p")
                model.newChat("p")
                for _ in 0..<200 where model.creating != nil { try await Task.sleep(for: .milliseconds(25)) }
                precondition(opens == attempt && closed == (attempt == 2))
            }
            return
        }
        model.start()
        func waitFor(_ unread: Bool) async throws -> Session {
            for _ in 0..<160 {
                if let row = model.focus.first?.sessions.first, row.unread == unread { return row }
                try await Task.sleep(for: .milliseconds(25))
            }
            throw URLError(.timedOut)
        }
        let session = try await waitFor(false)
        model.apply(.read(session.id, 123, unread: true))
        let stale = try await waitFor(true)
        // Only the desktop client can clear this flag. Wait for its event.
        _ = try await waitFor(false)
        print("PASS menu received desktop read event")
        let latest = try await waitFor(true)
        precondition(latest.unreadSince != stale.unreadSince)
        var closes = 0
        model.onOpen = { closes += 1 }
        model.openChat = { _ in false }
        model.open(latest)
        precondition(closes == 0)
        model.openChat = { $0 == latest.link }
        model.open(stale)
        try await Task.sleep(for: .milliseconds(300))
        let unchanged = try await model.api.decode("v1/core/state", as: MenuState.Envelope.self)
        precondition(unchanged.state.attention.unreadSince?[session.id] == latest.unreadSince)
        precondition(closes == 1)
        model.open(latest)
        precondition(closes == 2)
        let read = try await waitFor(false)
        precondition(read.state != "unread")
        print("PASS failed open and stale click preserve unread, successful open clears it")
    }
}
