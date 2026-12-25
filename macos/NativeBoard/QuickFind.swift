import Foundation

// Local, in-memory only. Never send a partial query to the history service.
enum Activity: String, CaseIterable {
    case waiting, running, unread, completed, pinned
    static let toolbar: [Activity] = [.waiting, .running, .unread]
    var title: String {
        switch self {
        case .waiting: return "Needs you"
        case .running: return "Running"
        case .unread: return "Unread"
        case .completed: return "Done"
        case .pinned: return "Pinned"
        }
    }
    var symbol: String {
        switch self {
        case .waiting: return "exclamationmark.circle.fill"
        case .running: return "play.circle.fill"
        case .unread: return "checkmark.circle.fill"
        case .completed: return "checkmark.circle.fill"
        case .pinned: return "pin.fill"
        }
    }
    var token: String { "is:" + rawValue }
    func includes(_ session: Session) -> Bool {
        if self == .completed { return session.state=="completed" || session.state=="unread" }
        return self == .pinned ? session.pinned : session.state == rawValue
    }
}

struct QuickFind {
    let activity: Activity?
    let terms: [String]
    init(_ text: String, filter: Activity? = nil) {
        var parts = text.split(whereSeparator: { $0.isWhitespace }).map(String.init)
        let first = parts.first?.lowercased()
        let token = Activity.allCases.first { $0.token == first }
        activity = token ?? filter
        if token != nil { parts.removeFirst() }
        terms = parts
    }
    func projectMatch(_ project: Project) -> Bool {
        activity == nil && terms.allSatisfy { (project.name.localizedStandardContains($0) || project.device.hint.localizedStandardContains($0)) }
    }
    func matches(_ session: Session, in project: Project) -> Bool {
        if let activity, project.deck || !activity.includes(session) { return false }
        return terms.allSatisfy {
            session.name.localizedStandardContains($0) || session.id.localizedCaseInsensitiveContains($0)
                || (project.name.localizedStandardContains($0) || project.device.hint.localizedStandardContains($0)) || session.task.localizedStandardContains($0)
        }
    }
    // History rows have no board membership. Keep them out of project actions.
    func history(_ index:MenuIndex,excluding visible:Set<String>) -> [Hit] {
        let source=Project(id:"",name:"Session history",deck:false,sessions:[])
        return index.rows.values.filter { row in
            !visible.contains(row.id) && terms.allSatisfy {
                row.id.localizedCaseInsensitiveContains($0) ||
                (row.name ?? "").localizedStandardContains($0) ||
                (row.currentTask ?? "").localizedStandardContains($0)
            }
        }.sorted {
            let a=$0.latestMessageAt ?? $0.recencyAt ?? 0,b=$1.latestMessageAt ?? $1.recencyAt ?? 0
            return a==b ? $0.id<$1.id:a>b
        }.map { row in
            Hit(project:source,chat:Session(id:row.id,name:row.name ?? "Untitled session",host:row.hostId,
                state:row.state ?? "stale",completed:row.latestTaskCompletedAt ?? 0,
                task:row.currentTask ?? "",pinned:false,unreadSince:nil))
        }
    }
    struct Hit {
        let project: Project
        let chat: Session?
        var id: String { project.id }
    }
    func results(_ projects: [Project]) -> [Hit] {
        var primary = [Hit](), chats = [Hit](), seen = Set<String>()
        for project in projects {
            if projectMatch(project) { primary.append(Hit(project: project, chat: nil)) }
            if terms.isEmpty && activity == nil { continue }
            for chat in project.sessions where matches(chat, in: project) {
                if activity != nil && !seen.insert(chat.id).inserted { continue }
                chats.append(Hit(project: project, chat: chat))
            }
        }
        return primary + chats
    }
}

extension Session {
    // Keep stored titles intact. The visible label can drop duplicate link markup.
    var displayTitle: String {
        guard name.hasPrefix("["), let split = name.range(of:"]("),
              let end = name[split.upperBound...].firstIndex(of:")") else { return name }
        let label = name[name.index(after:name.startIndex)..<split.lowerBound]
        let rest = name[name.index(after:end)...].trimmingCharacters(in:.whitespacesAndNewlines)
        if label == name[split.upperBound..<end] && !rest.isEmpty { return rest }
        return label.isEmpty ? name : String(label) + (rest.isEmpty ? "" : " " + rest)
    }
}
