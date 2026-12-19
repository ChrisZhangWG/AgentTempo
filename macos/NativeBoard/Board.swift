import Foundation
import AppKit

typealias Object = [String: Any]

struct Session: Identifiable, Equatable {
    let id: String
    let name: String
    let host: String?
    let state: String
    let completed: Double
    let task: String
    let pinned: Bool

    // Running and waiting take display priority without erasing the read flag.
    let unreadSince: Double?
    var unread: Bool { unreadSince != nil }

    var link: URL? {
        guard UUID(uuidString: id) != nil else { return nil }
        var url = URLComponents(string: "codex://threads/\(id)")
        if let host { url?.queryItems = [URLQueryItem(name: "hostId", value: host)] }
        return url?.url
    }
}

struct Project: Identifiable, Equatable {
    let id: String
    let name: String
    let deck: Bool
    let sessions: [Session]
    var rank: Int = 0
}

struct CodexWeekly: Decodable, Equatable {
    let remaining: Int
    let resetsAt: TimeInterval
    var reset: Date { Date(timeIntervalSince1970: resetsAt) }
    func valid(at date: Date) -> Bool {
        (0...100).contains(remaining) && reset > date && reset.timeIntervalSince(date) <= 604801
    }
}

// Decode only the fields needed by the menu. State changes can reuse this
// compact index, including sessions newly linked from the full board.
struct MenuIndex: Decodable {
    let codexWeekly: CodexWeekly?
    struct Row: Decodable {
        let id: String
        let name, currentTask, state, hostId,cwd,projectId: String?
        let latestTaskCompletedAt, latestMessageAt, nativeActivityAt, recencyAt: Double?
    }
    private struct Source: Decodable {
        struct Remote: Decodable { let ok: Bool? }
        let remote: [Remote]?
    }
    private enum Keys: CodingKey { case threads, sources, codexWeekly }
    let rows: [String: Row]
    let connection: String
    init(from decoder: Decoder) throws {
        let data = try decoder.container(keyedBy: Keys.self)
        codexWeekly = try? data.decode(CodexWeekly.self, forKey: .codexWeekly)
        let list = try data.decodeIfPresent([Row].self, forKey: .threads) ?? []
        rows = Dictionary(list.map { ($0.id, $0) }, uniquingKeysWith: { _, last in last })
        let remote = try data.decodeIfPresent(Source.self, forKey: .sources)?.remote ?? []
        connection = remote.isEmpty ? "Local" : remote.allSatisfy { $0.ok == true } ? "Local + SSH" : "Local · SSH offline"
    }
}

struct MenuState: Decodable {
    struct Envelope: Decodable { let state: MenuState }
    struct Workstreams: Decodable {
        struct Item: Decodable { let id, title: String }
        let items: [Item]
        let projectRoots:[String:String]?
    }
    struct Overview: Decodable {
        let projectOrderIds, hiddenWorkstreamIds: [String]?
        let projectLanes: [String: String]?
        let selectedThreads, dismissedThreads, sessionOrderByWorkstream: [String: [String]]?
        let pinnedSessionKeys: [String: Bool]?
    }
    struct Notifications: Decodable { let mode:String? }
    let notifications:Notifications?
    struct Attention: Decodable {
        let archivedThreads: [String: Bool]?
        let unreadSince, completionCursors: [String: Double]?
    }
    let workstreams: Workstreams
    let overview: Overview
    let attention: Attention
}

struct Board {
    let projects: [Project]
    let remote: String
    static func parse(_ state: MenuState, _ index: MenuIndex) -> Board {
        let overview = state.overview
        let items = state.workstreams.items
        var rank = [String: Int]()
        for (i, id) in (overview.projectOrderIds ?? []).enumerated() where rank[id] == nil { rank[id] = i }
        let lanes = overview.projectLanes ?? [:]
        let stored = Set(overview.hiddenWorkstreamIds ?? [])
        let selected = overview.selectedThreads ?? [:]
        let dismissed = overview.dismissedThreads ?? [:]
        let archived = state.attention.archivedThreads ?? [:]
        let unread = state.attention.unreadSince ?? [:]
        let pins = overview.pinnedSessionKeys ?? [:]
        let sorting = overview.sessionOrderByWorkstream ?? [:]
        let threads = index.rows
        var projects = [Project]()
        for (tone,item) in items.enumerated() {
            let key = item.id, title = item.title
            let chosen = selected[key] ?? []
            var remaining = Set(chosen).subtracting(dismissed[key] ?? [])
            var sessions = [Session]()
            for id in (sorting[key] ?? []) + chosen {
                guard remaining.remove(id) != nil, archived[id] != true, let t = threads[id] else { continue }
                let status = t.state ?? "stale"
                let signal = ["running","waiting"].contains(status) ? status : unread[id] != nil ? "unread" : status
                let task = t.currentTask ?? ""
                let name = t.name ?? ""
                let label = name.isEmpty || name.hasPrefix("<") || name.hasPrefix("# Files mentioned") ? task : name
                sessions.append(Session(id: id, name: label.isEmpty ? "Untitled session" : label,
                    host: t.hostId, state: signal,
                    completed: t.latestTaskCompletedAt ?? (unread[id] == nil ? nil : state.attention.completionCursors?[id]) ?? 0, task: task,
                    pinned: pins[key + ":" + id] == true, unreadSince: unread[id]))
            }
            let deck = stored.contains(key) || ["on-deck","onDeck"].contains(lanes[key] ?? "")
            projects.append(Project(id: key, name: title, deck: deck,
                sessions: sessions.sorted { $0.pinned && !$1.pinned }, rank: tone))
        }
        projects.sort { (rank[$0.id] ?? Int.max) < (rank[$1.id] ?? Int.max) }
        return Board(projects: projects, remote: index.connection)

    }
}

extension Project {
    var onBoard: Project { Project(id: id, name: name, deck: false, sessions: sessions, rank: rank) }

    func matching(_ query: String) -> Project? {
        let term = query.trimmingCharacters(in: .whitespacesAndNewlines)
        if term.isEmpty { return deck ? nil : self }
        if name.localizedCaseInsensitiveContains(term) { return self }
        let matches = sessions.filter { $0.name.localizedCaseInsensitiveContains(term) }
        if matches.isEmpty { return nil }
        return Project(id: id, name: name, deck: deck, sessions: matches, rank: rank)
    }
}

// Address the gap by its following card, so retries do not overwrite concurrent moves.
struct ProjectPlacement {
    let before: String?
    let fromDeck: Bool
}

enum Change {
    case moveProject(String, toDeck: Bool, placement: ProjectPlacement? = nil)
    case pin(String, String, Bool)
    case hide(String, Bool)
    case linkRow(String, String, String?)
    case alerts(String)
    case attach(String,String)
    case moveRow(String,String,String)
    case read(String, Double, unread: Bool = false, expectedSince: Double? = nil)
}

enum LaunchError: Error {
    case rejected(String, reset: Bool)
}

final class Service {
    let root: String
    private let client: URLSession
    init(port: Int) {
        precondition(port > 1024)
        root = "http://127.0.0.1:\(port)/api/"
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.timeoutIntervalForRequest = 35
        config.timeoutIntervalForResource = 86400
        client = URLSession(configuration: config)
    }

    func request(_ path: String) -> URLRequest {
        var req = URLRequest(url: URL(string: root + path)!)
        req.setValue("http://127.0.0.1:3000", forHTTPHeaderField: "Origin")
        return req
    }

    func decode<T: Decodable>(_ path: String, as type: T.Type) async throws -> T {
        let (data, response) = try await client.data(for: request(path))
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.badServerResponse) }
        return try JSONDecoder().decode(type, from: data)
    }

    func get(_ path: String) async throws -> Object {
        let (data, response) = try await client.data(for: request(path))
        guard (response as? HTTPURLResponse)?.statusCode == 200,
              let object = try JSONSerialization.jsonObject(with: data) as? Object else {
            throw URLError(.badServerResponse)
        }
        return object
    }

    func search(_ query:String,_ mode:Int) async throws -> Object {
        if mode==1 {
            var url=URLComponents()
            url.queryItems=[URLQueryItem(name:"q",value:query)]
            return try await get("session-content-search?"+(url.percentEncodedQuery ?? "").replacingOccurrences(of:"+",with:"%2B"))
        }
        guard !Runtime.isolated else{throw URLError(.cancelled)}
        var req=request("ai-session-search")
        req.httpMethod="POST"
        req.setValue("application/json",forHTTPHeaderField:"Content-Type")
        req.httpBody=try JSONSerialization.data(withJSONObject:["query":query,"mode":mode==3 ? "deep":"fast"])
        let (bytes,res)=try await client.data(for:req)
        guard (res as? HTTPURLResponse)?.statusCode==200,let data=try JSONSerialization.jsonObject(with:bytes) as? Object else{throw URLError(.badServerResponse)}
        return data
    }
    func notify(_ endpoint:String,_ object:Object) async throws {
        guard !Runtime.smoke else{return}
        var req=request(endpoint)
        req.httpMethod="POST"
        req.setValue("application/json",forHTTPHeaderField:"Content-Type")
        req.httpBody=try JSONSerialization.data(withJSONObject:object)
        let (_,res)=try await client.data(for:req)
        guard (res as? HTTPURLResponse)?.statusCode==200 else{throw URLError(.badServerResponse)}
    }
    func createSession(project: String, requestID: UUID) async throws -> (link: URL, opened: Bool) {
        guard !Runtime.smoke else {throw URLError(.cancelled)}
        for attempt in 0...1 {
            let state = try await get("v1/core/state")
            guard let token = state["writeToken"] as? String, !(state["degraded"] is Object),
                  state["degraded"] as? Bool != true else { throw URLError(.cannotWriteToFile) }
            var req = request("v1/core/sessions")
            req.httpMethod = "POST"
            req.timeoutInterval = 90
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.setValue(token, forHTTPHeaderField: "X-AgentTempo-Core-Token")
            req.httpBody = try JSONSerialization.data(withJSONObject: [
                "workstreamId": project, "taskId": NSNull(), "requestId": requestID.uuidString
            ])
            let (data, response) = try await client.data(for: req)
            let status = (response as? HTTPURLResponse)?.statusCode
            if status == 403 && attempt == 0 { continue }
            guard let result = try JSONSerialization.jsonObject(with: data) as? Object else {
                throw URLError(.cannotParseResponse)
            }
            guard status == 200 else {
                throw LaunchError.rejected(result["error"] as? String ?? "Couldn’t create chat",
                    reset: result["code"] as? String == "session_creation_needs_new_request"
                        || result["error"] as? String == "Project changed")
            }
            guard let id = result["threadId"] as? String, UUID(uuidString: id) != nil,
                  let url = URL(string: "codex://threads/\(id)") else { throw URLError(.cannotParseResponse) }
            return (url, result["opened"] as? Bool == true)
        }
        throw URLError(.badServerResponse)
    }

    // Fetch a fresh revision for each action. Retry a conflict on the newer
    // document, applying only the requested boolean, never a stale board.
    func change(_ change: Change) async throws {
        guard !Runtime.smoke else {throw URLError(.cancelled)}
        for _ in 0..<3 {
            let envelope = try await get("v1/core/state")
            guard var state = envelope["state"] as? Object, let rev = state["revision"] as? Int,
                  let token = envelope["writeToken"] as? String, !(envelope["degraded"] is Object), envelope["degraded"] as? Bool != true else {
                throw URLError(.cannotWriteToFile)
            }
            var req = request("v1/core/state")
            var payload: Object = ["mutationId": UUID().uuidString]
            switch change {
            case let .attach(key,id):
                guard var overview=state["overview"] as? Object,
                      var membership=state["memberships"] as? Object,
                      var attention=state["attention"] as? Object,
                      let items=(state["workstreams"] as? Object)?["items"] as? [Object],
                      items.contains(where:{$0["id"] as? String==key}) else{throw URLError(.badServerResponse)}
                var manual=membership["manual"] as? [String:[String]] ?? [:]
                if manual[id]?.contains(key) != true {manual[id,default:[]].append(key)}
                membership["manual"]=manual
                for field in ["selectedThreads","dismissedThreads","sessionOrderByWorkstream"]{
                    var groups=overview[field] as? [String:[String]] ?? [:]
                    if field=="dismissedThreads"{groups[key]?.removeAll{$0==id}}
                    else if groups[key]?.contains(id) != true {groups[key,default:[]].append(id)}
                    overview[field]=groups
                }
                var hidden=attention["archivedThreads"] as? Object ?? [:]
                hidden[id]=nil;attention["archivedThreads"]=hidden
                state["attention"]=attention;state["overview"]=overview;state["memberships"]=membership
            case let .alerts(mode):
                guard var config=state["notifications"] as? Object,
                      ["quiet","balanced","immediate"].contains(mode) else{throw URLError(.badServerResponse)}
                config["mode"]=mode
                state["notifications"]=config
            case let .moveRow(id,source,destination):
                req = request("v1/core/session-moves")
                req.httpMethod = "POST"
                payload["threadId"] = id
                payload["sourceId"] = source
                payload["targetId"] = destination
            case .read(let id, let completed, let unread, let expectedSince):
                // A newer result or manual mark-unread may have arrived during launch.
                if let expectedSince {
                    let attention = state["attention"] as? Object
                    let flags = attention?["unreadSince"] as? Object
                    guard flags?[id] as? Double == expectedSince else { return }
                }
                req = request("v1/core/thread-read-state")
                req.httpMethod = "POST"
                payload["threadId"] = id
                payload["unread"] = unread
                if unread {
                    payload["unreadSince"] = Int(Date().timeIntervalSince1970 * 1000)
                } else {
                    payload["completedAt"] = completed
                }
            case let .linkRow(key, id, before):
                guard var overview = state["overview"] as? Object else {throw URLError(.cannotParseResponse)}
                let chosen = (overview["selectedThreads"] as? [String:[String]])?[key] ?? []
                guard chosen.contains(id) else{throw URLError(.cannotWriteToFile)}
                for field in ["selectedThreads","sessionOrderByWorkstream","dismissedThreads"] {
                    var groups = overview[field] as? [String:[String]] ?? [:]
                    var list = (groups[key] ?? []).filter { $0 != id }
                    if field == "sessionOrderByWorkstream" {
                        var seen = Set(list)
                        list += chosen.filter { $0 != id && seen.insert($0).inserted }
                    }
                    if field != "dismissedThreads" {
                        list.insert(id,at:before.flatMap { list.firstIndex(of:$0) } ?? list.count)
                    }
                    groups[key] = list
                    overview[field] = groups
                }
                state["overview"] = overview
            case let .moveProject(id, toDeck, placement):
                guard let workstreams = state["workstreams"] as? Object,
                      let items = workstreams["items"] as? [Object],
                      items.contains(where: { $0["id"] as? String == id }),
                      var overview = state["overview"] as? Object,
                      var lanes = overview["projectLanes"] as? [String: String] else {
                    throw URLError(.cannotParseResponse)
                }
                if let placement {
                    let hidden = Set(overview["hiddenWorkstreamIds"] as? [String] ?? [])
                    let ids = items.compactMap { $0["id"] as? String }
                    func stored(_ key: String) -> Bool {
                        hidden.contains(key) || ["onDeck", "on-deck"].contains(lanes[key] ?? "")
                    }
                    guard !toDeck, stored(id) == placement.fromDeck,
                          let saved = overview["projectOrderIds"] as? [String] else {
                        throw URLError(.cannotWriteToFile)
                    }
                    var order = (saved + ids.filter { !saved.contains($0) }).filter { $0 != id }
                    if let next = placement.before {
                        guard ids.contains(next), !stored(next), let at = order.firstIndex(of: next) else {
                            throw URLError(.cannotWriteToFile)
                        }
                        order.insert(id, at: at)
                    } else {
                        let last = order.lastIndex { ids.contains($0) && !stored($0) }
                        order.insert(id, at: last.map { $0 + 1 } ?? 0)
                    }
                    overview["projectOrderIds"] = order
                }
                if placement?.fromDeck != false {
                    lanes[id] = toDeck ? "on-deck" : "focus"
                }
                overview["projectLanes"] = lanes
                if !toDeck && placement?.fromDeck != false {
                    let hidden = overview["hiddenWorkstreamIds"] as? [String] ?? []
                    overview["hiddenWorkstreamIds"] = hidden.filter { $0 != id }
                    var pins = overview["pinnedWorkstreamIds"] as? [String] ?? []
                    if !pins.contains(id) { pins.append(id) }
                    overview["pinnedWorkstreamIds"] = pins
                }
                state["overview"] = overview
            default:
                let section: String, field: String, key: String, enabled: Bool
                if case let .pin(project, id, on) = change {
                    (section, field, key, enabled) = ("overview", "pinnedSessionKeys", project + ":" + id, on)
                } else if case let .hide(id, on) = change {
                    (section, field, key, enabled) = ("attention", "archivedThreads", id, on)
                } else { return }
                guard var data = state[section] as? Object else { throw URLError(.cannotParseResponse) }
                var flags = data[field] as? Object ?? [:]
                flags[key] = enabled ? true : nil
                data[field] = flags
                state[section] = data
            }
            if req.httpMethod != "POST" {
                payload["state"] = state
                req.httpMethod = "PUT"
                req.setValue("\"core-\(rev)\"", forHTTPHeaderField: "If-Match")
            }
            req.setValue(token, forHTTPHeaderField: "X-AgentTempo-Core-Token")
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try JSONSerialization.data(withJSONObject: payload)
            let (_, response) = try await client.data(for: req)
            let code = (response as? HTTPURLResponse)?.statusCode
            if code == 200 { return }
            if code != 409 { break }
        }
        throw URLError(.cannotWriteToFile)
    }

    func listen(_ path: String, handle: @escaping @MainActor (String) -> Void) async {
        var retry = 1
        while !Task.isCancelled {
            do {
                let (stream, response) = try await client.bytes(for: request(path))
                guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.badServerResponse) }
                for try await line in stream.lines where line.hasPrefix("event: ") {
                    retry = 1
                    await handle(String(line.dropFirst(7)))
                }
            } catch { if Task.isCancelled { return } }
            await handle("offline")
            try? await Task.sleep(for: .seconds(retry))
            retry = min(30, retry * 2)
        }
    }
}

@MainActor final class Model: ObservableObject {
    let api: Service
    init(api: Service) { self.api = api }
    @Published var projects = [Project]()
    @Published var connection = "Connecting…"
    @Published var locked = false
    @Published var query = ""
    @Published var undoID: String?
    @Published var error = ""
    var onStatus: () -> Void = {}
    var showBoard: () -> Void = {}
    var onOpen: () -> Void = {}
    var close: () -> Void = {}
    var fullBoard=false
    private(set) var index: MenuIndex?
    private(set) var snapshot: MenuState?
    var expandedProjects = Set<String>()
    var menuOffset: CGFloat = 0
    // Bridge the drop and the next authoritative read without flashing the old order.
    @Published private(set) var pendingFocus: [Project]?
    private var placementSaved = false
    private var busy = false
    private var pending = false
    private var needsSessions = false
    private var streams = Set<String>()
    private var scheduled: Task<Void,Never>?
    private var retryRefresh: Task<Void,Never>?
    private var retryDelay = 1
    func start() {
        for path in ["v1/core/events","page-presence?tabId=menu-\(UUID().uuidString)"] {
            Task {
                await api.listen(path) { event in
                    if event == "offline" {
                        self.streams.remove(path)
                        self.connection = "Reconnecting…"
                        self.onStatus()
                    } else {
                        self.streams.insert(path)
                        self.refresh(sessions: event != "state")
                    }
                }
            }
        }
    }

    @Published private(set) var codexWeekly: CodexWeekly?
    enum RefreshFeedback {
        case idle, loading, updated, localOnly, failed
        var display: (icon:String, title:String) {
            switch self {
            case .idle: return ("arrow.clockwise","Refresh now")
            case .loading: return ("hourglass","Refreshing…")
            case .updated: return ("checkmark.circle.fill","Updated")
            case .localOnly: return ("exclamationmark.circle","Local only")
            case .failed: return ("exclamationmark.triangle","Failed")
            }
        }
    }
    @Published private(set) var feedback = RefreshFeedback.idle
    private var manualPending = false
    private var feedbackTask: Task<Void,Never>?
    func manualRefresh() {
        guard feedback != .loading else { return }
        feedbackTask?.cancel()
        feedback = .loading
        manualPending = true
        onStatus()
        refresh()
    }
    private func finishRefresh(_ result: RefreshFeedback, started: ContinuousClock.Instant) {
        feedbackTask = Task { [weak self] in
            do {
                try await Task.sleep(until: started.advanced(by:.milliseconds(350)), clock:.continuous)
                try Task.checkCancellation()
                self?.feedback = result
                self?.onStatus()
                try await Task.sleep(for:.milliseconds(result == .updated ? 1500 : 2800))
                self?.feedback = .idle
                self?.onStatus()
            } catch { return }
        }
    }

    func refresh(sessions: Bool = true) {
        needsSessions = needsSessions || sessions
        pending = true
        guard !busy, scheduled == nil else { return }
        scheduled = Task {
            try? await Task.sleep(for: .milliseconds(40))
            scheduled = nil
            busy = true
            while pending {
                pending = false
                let manualStart = manualPending ? ContinuousClock.now : nil
                manualPending = false
                let finishPlacement = placementSaved
                let full = needsSessions || index == nil
                needsSessions = false
                do {
                    if full { index = try await api.decode(fullBoard ? "codex-sessions":"codex-sessions?view=menu", as: MenuIndex.self) }
                    let result = try await api.decode("v1/core/state", as: MenuState.Envelope.self)
                    guard let index else { throw URLError(.cannotParseResponse) }
                    if codexWeekly != index.codexWeekly { codexWeekly = index.codexWeekly }
                    snapshot = result.state
                    let board = Board.parse(result.state, index)
                    if projects != board.projects {
                        projects = board.projects
                        expandedProjects.formIntersection(projects.lazy.filter { !$0.deck }.map(\.id))
                    }
                    let next = streams.count == 2 ? board.remote : "Reconnecting…"
                    if connection != next { connection = next }
                    retryRefresh?.cancel()
                    retryRefresh = nil
                    retryDelay = 1
                    if let manualStart {
                        finishRefresh(board.remote == "Local · SSH offline" ? .localOnly : .updated, started: manualStart)
                    }
                } catch {
                    if let manualStart { finishRefresh(.failed, started: manualStart) }
                    connection = "Offline"
                    needsSessions = needsSessions || full
                    if retryRefresh == nil {
                        let delay = retryDelay
                        retryDelay = min(30, retryDelay * 2)
                        retryRefresh = Task {
                            do { try await Task.sleep(for: .seconds(delay)) } catch { return }
                            retryRefresh = nil
                            refresh()
                        }
                    }
                }
                if finishPlacement {
                    pendingFocus = nil
                    placementSaved = false
                }
                onStatus()
            }
            busy = false
        }
    }

    var focus: [Project] { projects.filter { !$0.deck } }
    var searchTerm: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }
    var searchResults: [Project] {
        let term = searchTerm
        return term.isEmpty ? [] : projects.compactMap { $0.matching(term) }
    }
    var activeSignals: [Int] {
        var seen = Set<String>()
        var counts = [0,0,0]
        for project in projects where !project.deck {
            for row in project.sessions where seen.insert(row.id).inserted {
                switch row.state {
                case "running": counts[0] += 1
                case "waiting": counts[1] += 1
                case "unread": counts[2] += 1
                default: break
                }
            }
        }
        return counts
    }

    @discardableResult
    func moveProject(_ id: String, toDeck: Bool) -> Bool {
        guard projects.contains(where: { $0.id == id && $0.deck != toDeck }) else { return false }
        apply(.moveProject(id, toDeck: toDeck))
        return true
    }

    func place(_ id: String, at index: Int) {
        guard pendingFocus == nil, let project = projects.first(where: { $0.id == id }) else { return }
        var lane = focus.filter { $0.id != id }
        guard (0...lane.count).contains(index) else { return }
        let position = ProjectPlacement(before: index < lane.count ? lane[index].id : nil, fromDeck: project.deck)
        lane.insert(project.onBoard, at: index)
        guard lane != focus else { return }
        pendingFocus = lane
        apply(.moveProject(id, toDeck: false, placement: position))
    }

    func apply(_ action: Change) {
        let originalQuery = query
        Task {
            do {
                try await api.change(action)
                error = ""
                if case .moveProject(_, _, .some) = action { placementSaved = true }
                if case .moveProject = action, query == originalQuery { query = "" }
                if case let .hide(id, hidden) = action { undoID = hidden ? id : nil }
                refresh(sessions: false)
            } catch {
                if case .moveProject(_, _, .some) = action { pendingFocus = nil }
                self.error = "Couldn’t save. Try again."
                onStatus()
            }
        }
    }

    @Published private(set) var creating: String?
    @Published private(set) var availability = [String: String]()
    private var checkingFolders = false
    private var launchIDs = [String: UUID]()
    var openChat: (URL) -> Bool = { NSWorkspace.shared.open($0) }

    func checkFolders() {
        guard !checkingFolders else { return }
        checkingFolders = true
        Task {
            defer { checkingFolders = false }
            do {
                let result = try await api.get("v1/core/project-availability")
                let folders = result["projects"] as? [String: Object] ?? [:]
                let next = folders.mapValues {
                    $0["available"] as? Bool == true ? "Ready" : ($0["label"] as? String ?? "Unavailable")
                }
                if availability != next { availability = next }
            } catch { availability = [:] }
        }
    }

    func newChat(_ id: String) {
        guard creating == nil, availability[id] == "Ready", focus.contains(where: { $0.id == id }) else { return }
        creating = id
        error = ""
        // Keep the same receipt after a timeout so a retry cannot create a second draft.
        let request = launchIDs[id] ?? UUID()
        launchIDs[id] = request
        Task {
            defer { creating = nil;onStatus() }
            do {
                let launch = try await api.createSession(project: id, requestID: request)
                refresh()
                guard launch.opened || openChat(launch.link) else {
                    error = "Chat created. Click + to reopen."
                    return
                }
                launchIDs[id] = nil
                onOpen()
            } catch {
                if case LaunchError.rejected(let message, let reset) = error {
                    if reset { launchIDs[id] = nil }
                    self.error = message
                } else { self.error = "Couldn’t confirm chat. Try again." }
                checkFolders()
            }
        }
    }

    func open(_ session: Session) {
        guard let link = session.link, openChat(link) else {
            error = "Couldn’t open Codex"
            return
        }
        if let since = session.unreadSince {
            apply(.read(session.id, session.completed, expectedSince: since))
        }
        onOpen()
    }
}
