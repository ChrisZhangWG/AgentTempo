"""Adapt existing menu sources only in the build directory. Fail on upstream drift."""
import sys,pathlib
out=pathlib.Path(sys.argv[1])
def read(file):return (pathlib.Path('../MenuBar')/file).read_text()
def edit(old,new):
 global s
 assert old in s,old
 s=s.replace(old,new)
s=read('main.swift')
edit('let model = Model()','let model = Lab.connect()')
edit('    private lazy var foregroundReader = ForegroundReader(model: model)','')
edit('        foregroundReader.start()', '''        if Lab.benchmark { item.isVisible = false; desktop.runTests(); return }''')
edit('        installHover()', '        if !Lab.benchmark && !Lab.smoke { installHover() } else {item.isVisible=false}')
edit('item.autosaveName = "Tempo"', 'item.autosaveName = "TempoNativeLab"')
edit('button.title = "Tempo"', 'button.title = "Lab"')
edit('button.toolTip = "AgentTempo"', 'button.toolTip = "AgentTempo Native Lab"')
edit('self?.update() }','self?.update(); self?.desktop.sync() }')
edit('    func applicationShouldTerminate(','''    func applicationWillTerminate(_ notification: Notification) { Lab.shutdown() }
    func applicationShouldTerminate(''')
edit("""        guard desktop.isOpen else { return .terminateNow }
        desktop.whenSaved { ok in sender.reply(toApplicationShouldTerminate: ok) }
        return .terminateLater""", "        return .terminateNow")
(out/'main.swift').write_text(s)
s=read('Panel.swift')
edit('private let menuFonts','let menuFonts')
for key,ix in [('sky',10),('gold',12),('jade',11)]:
 a=s.index('    static let '+key+' =');b=s.index('\n',a)
 s=s[:a]+f'    static let {key} = Color(nsColor:Design.palettes[1][{ix}])'+s[b:]
a=s.index('        let accent: Color =');b=s.index('        VStack',a)
s=s[:a]+'''        let accent = Color(nsColor:Design.tone(project.rank))
        let initials = Design.initials(project.name)
'''+s[b:]
edit('cornerRadius: 12)', 'cornerRadius: Design.radius)')
edit('cornerRadius: 6)', 'cornerRadius: Design.control)')
(out/'Panel.swift').write_text(s)
s=read('Board.swift')
edit('codex-sessions?view=menu','codex-sessions')
edit('case hide(String, Bool)','case hide(String, Bool)\n    case moveRow(String,String,String)')
edit('            case .read(let id,', '''            case let .moveRow(id,source,destination):
                req = request("v1/core/session-moves")
                req.httpMethod = "POST"
                payload["threadId"] = id
                payload["sourceId"] = source
                payload["targetId"] = destination
            case .read(let id,''')
edit('let sessions: [Session]', 'let sessions: [Session]\n    var rank: Int = 0')
edit('deck: false, sessions: sessions)', 'deck: false, sessions: sessions, rank: rank)')
edit('deck: deck, sessions: matches)', 'deck: deck, sessions: matches, rank: rank)')
edit('for item in items {','for (tone,item) in items.enumerated() {')
edit('sessions.sorted { $0.pinned && !$1.pinned }))','sessions.sorted { $0.pinned && !$1.pinned }, rank: tone))')
edit('let latestTaskCompletedAt: Double?', 'let latestTaskCompletedAt, latestMessageAt, nativeActivityAt, recencyAt: Double?')
edit('private var index: MenuIndex?', 'private(set) var index: MenuIndex?\n    private(set) var snapshot: MenuState?')
edit('let board = Board.parse(result.state, index)','snapshot = result.state\n                    let board = Board.parse(result.state, index)')
edit('case hide(String, Bool)','case hide(String, Bool)\n    case linkRow(String, String, String?)')
edit('            case let .moveProject(id, toDeck, placement):','''            case let .linkRow(key, id, before):
                guard var overview = state["overview"] as? Object else {throw URLError(.cannotParseResponse)}
                let chosen = (overview["selectedThreads"] as? [String:[String]])?[key] ?? []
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
            case let .moveProject(id, toDeck, placement):''')
edit('init(port: Int = 4319) {','init(port: Int) {\n        precondition(port > 1024 && port != 4319)')
edit('init(api: Service = Service())','init(api: Service)')
edit('guard launch.opened || openChat(launch.link) else {','guard launch.opened || launch.link.scheme == "codex" else {')
(out/'Board.swift').write_text(s)
