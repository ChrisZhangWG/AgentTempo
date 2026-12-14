import Foundation

extension Board {
    static func parse(_ state: Object, _ snapshot: Object) -> Board {
        let decoder = JSONDecoder()
        return try! Board.parse(decoder.decode(MenuState.self, from: JSONSerialization.data(withJSONObject: state)),
                                decoder.decode(MenuIndex.self, from: JSONSerialization.data(withJSONObject: snapshot)))
    }
}

@main struct Check {
    @MainActor static func main() async throws {
        // Only run against a disposable service, never against port 4319.
        let api = Service(port: 46139)
        let id = "12345678-1234-1234-1234-123456789abc"
        let snapshot: Object = ["threads": [["id": id, "name": "Sample", "state": "running", "hostId": "remote-ssh-discovered:test"]]]
        func board() async throws -> Board {
            let envelope = try await api.get("v1/core/state")
            return Board.parse(envelope["state"] as! Object, snapshot)
        }
        let initial = try await board()
        let model = Model()
        model.projects = initial.projects
        let original = model.focus
        model.query = " notes "
        precondition(model.focus == original && model.searchResults.map(\.id) == ["empty"])
        model.query = "Sample"
        precondition(model.focus == original && model.searchResults.map(\.id) == ["example"])
        model.query = "   "
        precondition(model.searchResults.isEmpty && model.focus == original)
        let session = initial.projects[0].sessions[0]
        precondition(session.link?.host == "threads" && session.link?.query?.contains("hostId=") == true)
        try await api.change(.pin("example", id, true))
        let pinned = try await board()
        precondition(pinned.projects[0].sessions[0].pinned)
        try await api.change(.hide(id, true))
        let hidden = try await board()
        precondition(hidden.projects[0].sessions.isEmpty)
        try await api.change(.hide(id, false))
        try await api.change(.pin("example", id, false))
        try await api.change(.read(id, 123))
        try await api.change(.read(id, 123, unread: true))
        let flagged = try await board().projects[0].sessions[0]
        precondition(flagged.state == "running" && flagged.unread)
        let persisted = try await Service(port: 46139).get("v1/core/state")["state"] as! Object
        for status in ["completed", "waiting", "running"] {
            let snapshot: Object = ["threads": [["id": id, "state": status]]]
            let row = Board.parse(persisted, snapshot).projects[0].sessions[0]
            precondition(row.unread && row.state == (status == "completed" ? "unread" : status))
        }
        let opened = Model(api: api)
        opened.openChat = { $0 == session.link }
        let completed: Object = ["threads": [["id": id, "hostId": "remote-ssh-discovered:test", "state": "completed", "latestTaskCompletedAt": 123]]]
        let target = Board.parse(persisted, completed).projects[0].sessions[0]
        precondition(target.state == "unread")
        opened.open(target)
        for _ in 0..<100 {
            if try await !board().projects[0].sessions[0].unread { break }
            try await Task.sleep(for: .milliseconds(25))
        }
        let saved = try await api.get("v1/core/state")["state"] as! Object
        let done = Board.parse(saved, completed).projects[0].sessions[0]
        precondition(!done.unread && done.state == "completed")
        print("PASS opened completed chat returns to Done")
        print("PASS unread persistence and running/waiting priority")
        let restored = try await board()
        precondition(restored.projects == initial.projects)
        let state = try await api.get("v1/core/state")["state"] as! Object
        let attention = state["attention"] as! Object
        precondition((attention["completionCursors"] as! [String:Int])[id] == 123)
        precondition(initial.projects.compactMap { $0.matching("") }.map(\.id) == ["example"])
        precondition(initial.projects.compactMap { $0.matching("notes") }.map(\.id) == ["empty"])
        try await api.change(.moveProject("example", toDeck: true))
        let stored = try await board()
        precondition(stored.projects.allSatisfy(\.deck))
        precondition(stored.projects[0].matching("sample")?.sessions == [session])
        try await api.change(.moveProject("example", toDeck: false))
        let returned = try await board()
        precondition(returned.projects == initial.projects)
        try await api.change(.moveProject("empty", toDeck: false))
        let fresh = try await Service(port: 46139).get("v1/core/state")["state"] as! Object
        let focus = Board.parse(fresh, snapshot)
        precondition(focus.projects.map(\.id) == ["example", "empty"])
        precondition(!focus.projects[1].deck && focus.projects[1].sessions.isEmpty)
        let before = state["overview"] as! NSDictionary
        let after = fresh["overview"] as! NSDictionary
        for key in ["projectOrderIds","selectedThreads","sessionOrderByWorkstream","dismissedThreads"] {
            precondition((before[key] as! NSObject).isEqual(after[key]))
        }
        print("PASS store, search including empty, restore, saved order, fresh client")
        try await api.change(.moveProject("empty", toDeck: true))
        try await api.change(.moveProject("empty", toDeck: false,
            placement: ProjectPlacement(before: "example", fromDeck: true)))
        let placed = try await board()
        precondition(placed.projects == Array(focus.projects.reversed()))
        try await api.change(.moveProject("empty", toDeck: false,
            placement: ProjectPlacement(before: nil, fromDeck: false)))
        let reordered = try await board()
        precondition(reordered.projects == focus.projects)
        print("PASS restore at beginning and reorder to end without session changes")
        print("PASS pin, hide, restore, unpin, read, remote link")
    }
}
