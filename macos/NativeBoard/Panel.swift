import SwiftUI
import CoreText

extension Color {
    static let sky = Color(nsColor:Design.palettes[1][10])
    static let gold = Color(nsColor:Design.palettes[1][12])
    static let jade = Color(nsColor:Design.palettes[1][11])
    static let muted = Color(white: 0.66)
    static let line = Color.white.opacity(0.085)
}

// Keep Chinese in Songti SC Regular even alongside semibold Allo labels.
let menuFonts: [NSFontDescriptor] = {
    let cascade = [NSFontDescriptor(name: "STSongti-SC-Regular", size: 0)]
    return ["Allo-Regular", "Allo-SemiBold"].map {
        NSFontDescriptor(name: $0, size: 0).addingAttributes([.cascadeList: cascade])
    }
}()

extension Font {
    static func allo(_ size: CGFloat, _ strong: Bool = false) -> Font {
        Font(CTFontCreateWithFontDescriptor(menuFonts[strong ? 1 : 0], size, nil))
    }
}

struct Signal {
    let icon: String
    let color: Color
    let label: String
    init(_ code: String) {
        switch code {
        case "chatgpt": (icon, color, label) = ("bubble.left", .muted, "ChatGPT")
        case "running": (icon, color, label) = ("circle.dotted", .sky, "Running")
        case "waiting": (icon, color, label) = ("exclamationmark.circle.fill", .gold, "Needs you")
        case "unread": (icon, color, label) = ("checkmark.circle.fill", .jade, "Unread")
        case "completed": (icon, color, label) = ("checkmark.circle", .muted, "Done")
        default: (icon, color, label) = ("circle.dashed", .muted, "Unknown")
        }
    }
}

struct Tool: View {
    let icon: String
    let label: String
    var tint: Color = .muted
    var hoverTint: Color = .white
    let action: () -> Void
    @State private var hover = false
    var body: some View {
        Button(action: action) {
            Image(systemName: icon).font(.system(size: 12, weight: .medium))
                .foregroundStyle(hover ? hoverTint : tint)
                .frame(width: 24, height: 24).contentShape(Rectangle())
                .background(.white.opacity(hover ? 0.1 : 0), in: RoundedRectangle(cornerRadius: Design.control))
        }.help(label).accessibilityLabel(label).onHover { hover = $0 }
    }
}

// Keep the visual surface shared while preserving separate button hit regions.
private struct ChatPressed: PreferenceKey {
    static let defaultValue = false
    static func reduce(value: inout Bool, nextValue: () -> Bool) { value = value || nextValue() }
}

private struct ChatStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.frame(height: 43)
            .preference(key: ChatPressed.self, value: configuration.isPressed)
    }
}

private struct NewChatStyle: ButtonStyle {
    @State private var hovered = false
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.font(.system(size: 10.5, weight: .semibold))
            .foregroundStyle(hovered ? Color.white : Color(white: 0.82))
            .frame(width: 18, height: 18)
            .background(.white.opacity(configuration.isPressed ? 0.18 : hovered ? 0.115 : 0.055),
                        in: RoundedRectangle(cornerRadius: 5, style: .continuous))
            .frame(width: 24, height: 26).contentShape(Rectangle())
            .onHover { hovered = $0 }
    }
}

// Position a sibling button over the label, never a button inside the chat button.
private struct StatusBounds: PreferenceKey {
    static let defaultValue: Anchor<CGRect>? = nil
    static func reduce(value: inout Anchor<CGRect>?, nextValue: () -> Anchor<CGRect>?) {
        value = nextValue() ?? value
    }
}

private struct ReadLabel: View {
    let session: Session
    let rect: CGRect
    let toggle: () -> Void
    @State private var hovered = false

    var body: some View {
        let signal = Signal(session.state)
        let action = session.unread ? "Mark as read" : "Mark as unread"
        Button(action: toggle) {
            Text(signal.label).font(.allo(11.5)).fixedSize()
                .foregroundStyle(signal.color).underline(hovered)
                .frame(width: rect.width + 4, height: max(17, rect.height))
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help(action).accessibilityLabel(action + " · " + session.name)
        .onHover { hovered = $0 }
        .position(x: rect.midX, y: rect.midY)
    }
}

struct SessionRow: View {
    static func copyID(_ id: String, to pasteboard: NSPasteboard) {
        pasteboard.clearContents()
        pasteboard.setString(id, forType: .string)
    }
    private func toggleRead() {
        if let event = NSApp.currentEvent, [.leftMouseUp, .leftMouseDown].contains(event.type),
           event.clickCount > 1 { return }
        model.apply(.read(session.id, session.completed, unread: !session.unread))
    }

    @State private var confirmed = false
    private func activate() {
        if let event = NSApp.currentEvent, [.leftMouseUp, .leftMouseDown].contains(event.type),
           event.clickCount > 1 { return }
        guard !confirmed else { return }
        confirmed = true
        model.open(session, fromMenu: true)
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.17) { confirmed = false }
    }
    @ObservedObject var model: Model
    let project: String
    let session: Session
    @State private var hover = false
    var body: some View {
        let position=ChatPosition(project:project,chat:session.id)
        let signal = Signal(session.state)
        HStack(spacing: 1) {
            Button { activate() } label: {
                HStack(spacing: 8) {
                    Image(systemName: signal.icon).font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(signal.color).frame(width: 15)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(session.displayTitle).font(.allo(13.5, session.state != "completed"))
                            .foregroundStyle(session.state == "completed" ? Color(white: 0.82) : .white)
                        HStack(spacing: 6) {
                            Text(signal.label).fixedSize().hidden()
                                .anchorPreference(key: StatusBounds.self, value: .bounds) { $0 }
                            if !session.task.isEmpty && session.task != session.name && !session.task.hasPrefix("<") {
                                Text(session.task).font(.allo(11.5, false)).foregroundStyle(Color.muted)
                            }
                        }.font(.allo(11.5))
                    }.lineLimit(1)
                    Spacer(minLength: 0)
                }.frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
            }.buttonStyle(ChatStyle()).help(session.openLabel + " · " + session.name)
            .overlayPreferenceValue(StatusBounds.self) { anchor in
                if let anchor {
                    GeometryReader { proxy in
                        ReadLabel(session: session, rect: proxy[anchor], toggle: toggleRead)
                    }
                }
            }
            if hover || session.pinned {
                Tool(icon: session.pinned ? "pin.fill" : "pin", label: session.pinned ? "Unpin" : "Pin",
                     tint: session.pinned ? .sky : .muted) {
                    model.apply(.pin(project, session.id, !session.pinned))
                }
            }
            if hover {
                Tool(icon: "eye.slash", label: "Hide from board") { model.apply(.hide(session.id, true)) }
            }
        }
        .padding(.leading, 9).padding(.trailing, 5).frame(height: 43)
        .background {
            if let spot=model.menuSpot, spot.matches.contains(position) {
                let tint=spot.kind == .completed ? Color.jade : Signal(spot.kind?.rawValue ?? "running").color
                RoundedRectangle(cornerRadius:7).fill(tint.opacity(spot.target==position ? 0.30:0.17))
                    .overlay(RoundedRectangle(cornerRadius:7).strokeBorder(tint,lineWidth:1))
                    .allowsHitTesting(false)
            }
        }
        .backgroundPreferenceValue(ChatPressed.self) { pressed in
            RoundedRectangle(cornerRadius: 7, style: .continuous)
                .fill(confirmed ? Color.white.opacity(0.15) :
                      pressed ? Color.black.opacity(0.22) : Color.white.opacity(hover ? 0.065 : 0))
                .allowsHitTesting(false)
        }
        .contentShape(Rectangle()).onHover { hover = $0 }
        .contextMenu {
            Button(session.openLabel) { model.open(session, fromMenu: true) }
            if let link = session.link {
                Button("Copy session link") { Self.copyID(link.absoluteString, to: .general) }
            }
            Button("Copy ID") { Self.copyID(session.id, to: .general) }
            Button(session.pinned ? "Unpin" : "Pin") { model.apply(.pin(project, session.id, !session.pinned)) }
            Button("Hide from board") { model.apply(.hide(session.id, true)) }
        }
    }
}

// Keep dragging inside the menu. No system pasteboard or cross-app drops.
@MainActor final class ProjectDrag: ObservableObject {
    @Published var chat: MenuChatLift?
    @Published var landing: MenuChatLift?
    private var landingToken = UUID()
    func land(_ lift: MenuChatLift, at origin: CGPoint) {
        let token = UUID()
        landingToken = token
        landing = lift
        withAnimation(.easeOut(duration:0.135)) {
            landing?.point = CGPoint(x:origin.x+lift.grab.x,y:origin.y+lift.grab.y)
        }
        DispatchQueue.main.asyncAfter(deadline:.now()+0.14) { [weak self] in
            if self?.landingToken == token { self?.landing = nil }
        }
    }
    var previewTop: CGFloat?
    func holdPreview() { cancelDismissal() }
    @Published var point: CGPoint?
    var project: Project?
    var cancelled = false
    var frames = [Bool: CGRect]()
    var board = CGRect.zero

    struct Flight {
        let project: Project
        let origin: CGRect
        let grab: CGPoint
        let expanded: Bool
        var cursor: CGPoint
        var tilt = 0.0
        var folder = false
        var landing = false
        var fading = false
        var arrived = false
    }
    @Published private(set) var flight: Flight?
    var folders = [String: CGRect]()
    private var landingTask: Task<Void, Never>?
    private var velocity = 0.0
    private var lastTime = 0.0
    private var reduced: Bool { NSWorkspace.shared.accessibilityDisplayShouldReduceMotion }

    func begin(_ source: Project, start: CGPoint, expanded: Bool, model: Model) {
        guard !cancelled, project == nil, model.pendingFocus == nil,
              let frame = source.deck ? folders[source.id] : cards[source.id],
              let full = model.projects.first(where: { $0.id == source.id }) else { return }
        landingTask?.cancel()
        velocity = 0
        lastTime = ProcessInfo.processInfo.systemUptime
        flight = Flight(project: full, origin: frame,
                        grab: CGPoint(x: start.x - frame.minX, y: start.y - frame.minY),
                        expanded: expanded, cursor: start, folder: source.deck)
    }

    private func follow(_ location: CGPoint) {
        point = location
        guard var visual = flight, !visual.landing else { return }
        let now = ProcessInfo.processInfo.systemUptime
        velocity = velocity * 0.6 + Double(location.x - visual.cursor.x) / max(8, (now - lastTime) * 1000) * 0.4
        lastTime = now
        visual.cursor = location
        visual.folder = visual.project.deck ? !leftCabinet : target(true)
        visual.tilt = reduced || visual.folder ? 0 : -1.4 + min(4, max(-4, velocity * 2.6))
        flight = visual
    }

    // Keep a single floating copy until the destination has finished moving.
    // Only the presentation is deferred. The drop is committed on mouse-up.
    func settle(stored: Bool = false, cancelledDrop: Bool = true) {
        guard var visual = flight, !visual.landing else { reset(); return }
        let backToFolder = cancelledDrop && visual.project.deck
        let returning = backToFolder || stored
        visual.landing = true
        flight = visual
        reset()
        guard !reduced else { flight = nil; return }
        landingTask = Task { @MainActor in
            do { try await Task.sleep(for: .milliseconds(16)) } catch { return }
            let destination = stored ? frames[true] : backToFolder ? visual.origin : cards[visual.project.id]
            guard let destination else { flight = nil; return }
            let duration = returning ? 0.18 : 0.22
            visual.folder = returning
            visual.arrived = true
            visual.fading = returning
            visual.tilt = 0
            visual.cursor = CGPoint(x: destination.minX + visual.grab.x, y: destination.minY + visual.grab.y)
            if stored { visual.cursor = CGPoint(x: destination.midX, y: destination.midY) }
            withAnimation(.timingCurve(0.23, 1, 0.32, 1, duration: duration)) { flight = visual }
            do { try await Task.sleep(for: .seconds(duration)) } catch { return }
            flight = nil
        }
    }

    func clear() {
        chat = nil
        dismissPeek()
        landingTask?.cancel()
        flight = nil
        reset()
    }

    private func zone(_ deck: Bool) -> CGRect? {
        frames[deck]?.insetBy(dx: -9, dy: -8).offsetBy(dx: 5, dy: 0)
    }

    func scale(_ deck: Bool) -> CGFloat {
        guard let point, let project, project.deck != deck, let zone = zone(deck) else { return 1 }
        let dx = max(zone.minX - point.x, point.x - zone.maxX, 0)
        let dy = max(zone.minY - point.y, point.y - zone.maxY, 0)
        // Match the full board's proximity curve in use-project-pointer-drag.ts.
        let t = max(0, 1 - hypot(dx, dy) / 160)
        return 1 + 0.18 * t * t * (3 - 2 * t)
    }

    func target(_ deck: Bool) -> Bool {
        guard let point, let project, project.deck != deck else { return false }
        return zone(deck)?.contains(point) == true
    }

    @Published private(set) var peek: String?
    static let peekGrace: TimeInterval = 0.5
    private var pendingDismissal: DispatchWorkItem?

    private func cancelDismissal() {
        pendingDismissal?.cancel()
        pendingDismissal = nil
    }

    func leaveStack() {
        // Start once on exit. Further movement outside must not extend the delay.
        guard chat == nil, peek != nil, pendingDismissal == nil else { return }
        let task = DispatchWorkItem { [weak self] in self?.dismissPeek() }
        pendingDismissal = task
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.peekGrace, execute: task)
    }

    func dismissPeek() {
        cancelDismissal()
        if peek != nil { peek = nil }
    }

    func previewFrame(_ project: Project) -> CGRect? {
        guard let card = cards[project.id], board.intersects(card) else { return nil }
        let height = min(board.height, 35 + CGFloat(project.sessions.count) * 44)
        return CGRect(x: card.minX, y: max(board.minY, min(card.minY, board.maxY - height)),
                      width: card.width, height: height)
    }

    static let headerHeight: CGFloat = 27
    private func inChatArea(_ point:CGPoint, _ rect:CGRect?) -> Bool {
        guard let rect else{return false}
        return rect.contains(point) && point.y >= rect.minY + Self.headerHeight + 1
    }

    func hoverStack(_ point: CGPoint, items: [Project], folded: Set<String>) {
        guard chat == nil else { return }
        guard flight == nil else { dismissPeek(); return }
        guard board.contains(point) else { leaveStack(); return }
        if let peek, folded.contains(peek), let item = items.first(where: { $0.id == peek }),
           item.sessions.count > 1, inChatArea(point,previewFrame(item)) { cancelDismissal(); return }
        let next = items.first {
            folded.contains($0.id) && $0.sessions.count > 1 && inChatArea(point,cards[$0.id])
        }?.id
        guard let next else { leaveStack(); return }
        cancelDismissal()
        if next != peek { peek = next }
    }

    var cards = [String: CGRect]()
    var cabinet = CGRect.zero
    private(set) var leftCabinet = false
    private(set) var index: Int?
    private var measured: CGPoint?

    func preview(_ focus: [Project]) -> [Project] {
        guard let project, let index else { return focus }
        var items = focus.filter { $0.id != project.id }
        items.insert((focus.first{$0.id==project.id} ?? project).onBoard, at: min(items.count, index))
        return items
    }

    func update(_ location: CGPoint, source: Project, model: Model, scrolled: Bool = false) {
        guard !cancelled, flight?.landing == false, model.pendingFocus == nil,
              let full = model.projects.first(where: { $0.id == source.id && $0.deck == source.deck }) else {
            if flight?.landing != true { clear() }
            return
        }
        project = full
        if source.deck && !cabinet.contains(location) { leftCabinet = true }
        defer { follow(location) }
        guard board.contains(location), !source.deck || leftCabinet else {
            index = nil
            measured = nil
            return
        }
        // Layout animation alone must never change the proposed position.
        if !scrolled, let measured, hypot(measured.x - location.x, measured.y - location.y) < 8 { return }
        measured = location
        if index == nil && !source.deck { index = model.focus.firstIndex { $0.id == full.id } }
        let lane = preview(model.focus)
        let slots = lane.compactMap { item in cards[item.id].map { (item.id, $0) } }
        guard !slots.isEmpty else { index = 0; return }
        if slots.allSatisfy({ location.y > $0.1.maxY }) {
            index = lane.filter { $0.id != full.id }.count
            return
        }
        func distance(_ r: CGRect) -> CGFloat {
            let dx = max(r.minX - location.x, location.x - r.maxX, 0)
            let dy = max(r.minY - location.y, location.y - r.maxY, 0)
            return dx * dx + dy * dy
        }
        // A tall neighbor across the gutter must not steal the shorter column's empty space.
        let column = slots.filter { ($0.1.midX < board.midX) == (location.x < board.midX) }
        let candidates = column.isEmpty ? slots : column
        guard let (id, rect) = candidates.min(by: { distance($0.1) < distance($1.1) }), id != full.id,
              let at = lane.filter({ $0.id != full.id }).firstIndex(where: { $0.id == id }) else { return }
        let after = location.y > rect.maxY || (location.y >= rect.minY && location.x >= rect.midX)
        index = at + (after ? 1 : 0)
    }

    func finish(_ source: Project, model: Model) {
        guard !cancelled, project?.id == source.id else { settle(); return }
        if target(true) {
            model.moveProject(source.id, toDeck: true)
            settle(stored: true, cancelledDrop: false)
        } else if let position = index ?? (target(false) ? model.focus.count : nil) {
            model.place(source.id, at: position)
            settle(cancelledDrop: false)
        } else { settle() }
    }

    func reset() {
        project = nil
        measured = nil
        index = nil
        leftCabinet = false
        point = nil
    }
}

// A single hierarchy keeps the source gesture and expanded rows alive across columns.
private struct BoardColumns: Layout {

    private func measure(_ width: CGFloat, _ subviews: Subviews) -> ([CGRect], CGFloat) {
        let column = max(1, (width - 10) / 2)
        var heights = [CGFloat.zero, CGFloat.zero]
        var frames = [CGRect]()
        // Use the actual height for both collapsed and fully expanded cards.
        for view in subviews {
            let side = heights[0] <= heights[1] ? 0 : 1
            let h = view.sizeThatFits(.init(width: column, height: nil)).height
            frames.append(CGRect(x: CGFloat(side) * (column + 10), y: heights[side], width: column, height: h))
            heights[side] += h + 10
        }
        return (frames, max(0, max(heights[0], heights[1]) - 10))
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? 664
        return CGSize(width: width, height: measure(width, subviews).1)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for (view, frame) in zip(subviews, measure(bounds.width, subviews).0) {
            view.place(at: CGPoint(x: bounds.minX + frame.minX, y: bounds.minY + frame.minY),
                       anchor: .topLeading, proposal: ProposedViewSize(frame.size))
        }
    }
}

private struct ProjectGesture: ViewModifier {
    let drag: ProjectDrag
    let project: Project
    let model: Model
    var floating = false
    var expansion: Binding<Bool> = .constant(false)
    @GestureState private var active = false

    func body(content: Content) -> some View {
        content.highPriorityGesture(DragGesture(minimumDistance: 6, coordinateSpace: .named("panel"))
            .updating($active) { _, active, _ in active = true }
            .onChanged { value in
                if drag.project == nil {
                    drag.begin(project, start: value.startLocation, expanded: expansion.wrappedValue, model: model)
                }
                drag.update(value.location, source: project, model: model)
            }
            .onEnded { value in
                guard drag.project?.id == project.id else { return }
                drag.update(value.location, source: project, model: model)
                drag.finish(project, model: model)
            })
            .onChange(of: active) {
                if !active {
                    drag.cancelled = false
                    if drag.project?.id == project.id { drag.settle() }
                }
            }
            .onDisappear { if !floating && drag.project?.deck == project.deck && drag.project?.id == project.id { drag.settle() } }
    }
}

private struct LaneTarget: View {
    let deck: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @ObservedObject var drag: ProjectDrag
    var body: some View {
        let over = drag.target(deck)
        let scale = reduceMotion ? 1 : drag.scale(deck)
        let visible = drag.project?.deck == !deck
        HStack(spacing: 5) {
            Image(systemName: deck ? "tray" : "square.grid.2x2").font(.system(size: 11, weight: .medium))
            Text(deck ? "On Deck" : "Focus").font(.allo(12.5, true))
        }
        .fixedSize().padding(.horizontal, 9).frame(height: 27)
        .foregroundStyle(over ? Color.sky : deck ? Color.muted : Color.white)
        .background(over ? Color.sky.opacity(0.17) : .white.opacity(deck ? 0.035 : 0.09), in: RoundedRectangle(cornerRadius: 7))
        .overlay(RoundedRectangle(cornerRadius: 7).strokeBorder(over ? Color.sky : Color.line))
        .scaleEffect(scale, anchor: UnitPoint(x: 0.15, y: 0.5))
        .animation(reduceMotion ? nil : .easeOut(duration: 0.11), value: scale)
        .contentShape(Rectangle())
        .onGeometryChange(for: CGRect.self) { $0.frame(in: .named("panel")) } action: { drag.frames[deck] = $0 }
        .opacity(visible ? 1 : 0)
        .accessibilityHidden(!visible)
        .allowsHitTesting(false)
        .animation(reduceMotion ? nil : .easeOut(duration: 0.09), value: visible)

    }
}

struct Card: View {
    @ObservedObject var model: Model
    let project: Project
    let index: Int
    let drag: ProjectDrag
    var floating = false
    var expandedCopy = false
    var previewHeight: CGFloat? = nil
    private var expanded: Bool {
        floating ? expandedCopy : !model.foldedMenu.contains(project.id)
    }
    private var expansion: Binding<Bool> {
        Binding(get: { expanded }, set: { open in
            guard !floating else { return }
            drag.dismissPeek()
            model.menuRevealed.remove(project.id)
            if open { model.collapsedMenuProjects.remove(project.id) }
            else { model.collapsedMenuProjects.insert(project.id) }
        })
    }
    private var rows: some View {
        VStack(spacing: 1) {
            ForEach(Array(project.sessions.enumerated()),id:\.element.id) { index, session in
                SessionRow(model: model, project: project.id, session: session)
                    .modifier(MenuChatGesture(drag:drag,model:model,project:project.id,session:session,enabled:!floating && !project.deck,index:index))
            }
        }.padding(4)
        .onGeometryChange(for: CGFloat?.self) { proxy in
            previewHeight == nil ? nil : proxy.frame(in:.named("panel")).minY + 4
        } action: { top in if let top { drag.previewTop = top } }
    }
    private func stack(_ top: Session) -> some View {
        ZStack(alignment: .top) {
            ForEach([2, 1, 0], id: \.self) { layer in
                let inset = CGFloat(layer) * 6
                RoundedRectangle(cornerRadius: 8)
                    .fill(Color(white: 0.14))
                    .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Color.line))
                    .frame(height: 43).padding(.horizontal, inset).padding(.top, inset)
            }
            SessionRow(model: model, project: project.id, session: top)
        }.padding(4)
    }
    @State private var headerHover = false
    private var showNewChat: Bool {
        !floating && !project.deck && drag.project == nil && (headerHover || model.creating == project.id)
    }
    var body: some View {
        let remote = project.device.remote && !project.device.offline
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                DeviceMark(device: project.device)
                Text(project.name).font(.allo(13, true)).lineLimit(1)
                if project.device.offline { Text("Offline").font(.allo(11)).foregroundStyle(Color.muted) }
                Spacer(minLength: 1)
                if project.deck {
                    Label("On Deck", systemImage: "tray").font(.allo(11)).foregroundStyle(Color.muted).fixedSize()
                }
                Text(String(project.sessions.count)).font(.allo(11.5)).foregroundStyle(Color.muted)
                    .frame(minWidth: 18, alignment: .center)
                    .opacity(showNewChat ? 0 : 1)
                if !project.sessions.isEmpty {
                    Image(systemName: expanded ? "chevron.down" : "chevron.right").font(.system(size: 9)).foregroundStyle(Color.muted)
                }
            }
            .padding(.horizontal, 11).frame(height: ProjectDrag.headerHeight).contentShape(Rectangle())
            .focusable()
            .accessibilityElement(children: .combine)
            .accessibilityAction(named: Text(project.deck ? "Return to Focus" : "Move to On Deck")) {
                model.moveProject(project.id, toDeck: !project.deck)
            }
            .onKeyPress(.return) {
                guard !project.sessions.isEmpty else { return .ignored }
                expansion.wrappedValue.toggle()
                return .handled
            }
            .onTapGesture { if !project.sessions.isEmpty { expansion.wrappedValue.toggle() } }
            .modifier(ProjectGesture(drag: drag, project: project, model: model, floating: floating, expansion: expansion))
            .contextMenu {
                Button(project.deck ? "Return to Focus" : "Move to On Deck") {
                    model.moveProject(project.id, toDeck: !project.deck)
                }
                if !project.sessions.isEmpty { Button(expanded ? "Collapse" : "Expand") { expansion.wrappedValue.toggle() } }
            }
            .help(project.deck ? "Drag to Focus" : "Click to collapse or expand · Drag to reorder or move to On Deck")
            .overlay(alignment: .trailing) {
                if showNewChat {
                    let status = model.availability[project.id]
                    let enabled = status == "Ready" && model.creating == nil
                    let label = model.creating != nil ? "Creating session…" :
                        (enabled ? "New chat in " + project.name : status ?? "Checking project…")
                    Button {
                        if let event = NSApp.currentEvent, event.type == .leftMouseUp, event.clickCount > 1 { return }
                        model.newChat(project.id)
                    } label: {
                        Image(systemName: model.creating == project.id ? "ellipsis" : "plus")
                    }
                    .buttonStyle(NewChatStyle())
                    .help(label).accessibilityLabel(label)
                    .disabled(!enabled)
                    .opacity(enabled || model.creating == project.id ? 1 : 0.5)
                    .padding(.trailing, !project.sessions.isEmpty ? 25 : 8)
                }
            }
            .onHover { headerHover = $0 }
            if !project.sessions.isEmpty {
                Rectangle().fill(Color.line).frame(height: 1).padding(.horizontal, 10)
                if let previewHeight, previewHeight < 35 + CGFloat(project.sessions.count) * 44 {
                    ScrollView { rows }.frame(height: max(0, previewHeight - 28))
                } else if expanded || project.sessions.count == 1 || previewHeight != nil {
                    rows
                } else if let top = project.stackTop {
                    stack(top)
                }
            }
        }
        .background(remote ? Color(red: 0.104, green: 0.137, blue: 0.164) : Color(white: 0.119)).clipShape(RoundedRectangle(cornerRadius: Design.radius))
            .overlay(RoundedRectangle(cornerRadius: Design.radius).strokeBorder(Color.line))
    }
}

private struct DeviceMark: View {
    let device: ProjectDevice
    var body: some View {
        Image(nsImage: device.logo).renderingMode(.template)
            .foregroundStyle(device.remote && !device.offline ? Color.sky : Color.muted)
            .frame(width: 21, height: 18)
            .help(device.hint).accessibilityLabel(device.label)
    }
}

private struct SearchCabinet: View {
    @State private var folded = Set<String>()
    @ObservedObject var model: Model
    let drag: ProjectDrag
    let locate: (String) -> Void
    let restore: (Project) -> Void
    @State private var toggled = Set<String>()

    private func folder(_ project: Project) -> some View {
        let matchedSession = !model.quickFilter.projectMatch(project)
        let open = toggled.contains(project.id) ? !matchedSession : matchedSession
        return VStack(spacing: 0) {
            HStack(spacing: 9) {
                Image(systemName: "line.3.horizontal").font(.system(size: 10)).foregroundStyle(Color.muted)
                DeviceMark(device: project.device)
                Text(project.name).font(.allo(13, true)).lineLimit(1)
                Spacer(minLength: 0)
                if !project.sessions.isEmpty {
                    Image(systemName: open ? "chevron.up" : "chevron.down").font(.system(size: 9)).foregroundStyle(Color.muted)
                }
            }
            .padding(.horizontal, 10).frame(height: 36).contentShape(Rectangle())
            .focusable().focusEffectDisabled().accessibilityElement(children: .combine)
            .accessibilityAction(named: Text("Return to Focus")) { restore(project) }
            .onTapGesture { toggled.formSymmetricDifference([project.id]) }
            .onKeyPress(.return) { toggled.formSymmetricDifference([project.id]); return .handled }
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .named("panel")) } action: { drag.folders[project.id] = $0 }
            .modifier(ProjectGesture(drag: drag, project: project, model: model))
            .contextMenu { Button("Return to Focus") { restore(project) } }
            .help(project.device.hint + " · Drag onto the board or click to preview sessions")
            if open {
                if project.sessions.isEmpty {
                    Text("No selected sessions").font(.allo(12)).foregroundStyle(Color.muted).padding(.bottom, 9)
                }
                ForEach(project.sessions) { session in
                    SessionRow(model: model, project: project.id, session: session).padding(.horizontal, 4)
                }
            }
        }
        .background((project.device.remote ? Color.sky : Color.white).opacity(open ? 0.14 : 0.07), in: RoundedRectangle(cornerRadius: 8))
        .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder((project.device.remote ? Color.sky : Color.white).opacity(open ? 0.5 : 0.16)))
    }

    private func cabinet(_ group: DeviceGroup) -> some View {
        let stored = group.projects.filter(\.deck)
        let current = group.projects.filter { !$0.deck }
        return VStack(alignment: .leading, spacing: 7) {
            Button { folded.formSymmetricDifference([group.id]) } label: {
                HStack(spacing: 7) {
                    DeviceMark(device: group.device)
                    Text(group.device.label).font(.allo(14, true))
                    Spacer()
                    Text(String(group.projects.count)).font(.allo(12)).foregroundStyle(Color.muted)
                    Image(systemName: folded.contains(group.id) ? "chevron.right" : "chevron.down")
                        .font(.system(size: 10)).frame(width: 13)
                }.frame(height: 32).contentShape(Rectangle())
            }.buttonStyle(.plain).help(group.device.hint)
            if !folded.contains(group.id) {
                if !stored.isEmpty {
                    Label("On Deck", systemImage: "archivebox").font(.allo(13, true))
                    Label("Drag a folder onto the board", systemImage: "arrow.left")
                        .font(.allo(12)).foregroundStyle(Color.muted).padding(.bottom, 3)
                    ForEach(stored) { project in folder(project) }
                }
                if !current.isEmpty {
                    Label(model.quickFilter.activity?.title ?? "In Focus", systemImage: "square.grid.2x2").font(.allo(13, true))
                        .padding(.top, stored.isEmpty ? 0 : 8)
                    ForEach(current) { project in
                        Button { locate(project.id) } label: {
                            HStack {
                                DeviceMark(device: project.device)
                                Text(project.name).font(.allo(13, true)).lineLimit(1)
                                Spacer()
                                Image(systemName: "scope").foregroundStyle(Color.muted)
                            }.padding(.horizontal, 9).frame(height: 32).contentShape(Rectangle())
                        }.help("Locate on the board")
                        if !model.quickFilter.projectMatch(project) {
                            ForEach(project.sessions) { SessionRow(model: model, project: project.id, session: $0) }
                        }
                    }
                }
            }
        }
    }

    var body: some View {
        let results = model.searchResults
        ScrollView {
            VStack(alignment: .leading, spacing: 10) {
                ForEach(DeviceGroup.groups(results)) { group in
                    cabinet(group)
                }
                if results.isEmpty {
                    Text("No matching projects or chats").font(.allo(13,true))
                    Text("Try fewer words or clear the filter.").font(.allo(12)).foregroundStyle(Color.muted)
                    Button("Clear filter") { model.resetSearch() }.foregroundStyle(Color.sky)
                }
            }.frame(maxWidth: .infinity, alignment: .leading).padding(14)
        }
        .background(Color(white: 0.13))
        .overlay(alignment: .leading) { Rectangle().fill(Color.line).frame(width: 1) }
        .shadow(color: .black.opacity(0.28), radius: 8, x: -4)
        .onChange(of: model.searchTerm) { toggled.removeAll(); folded.removeAll() }
        .onDisappear { if drag.project?.deck == true { drag.settle() } }
    }
}

private struct MenuDotButton: View {
    let portrait: DotPortrait
    let open: () -> Void
    @State private var hovered = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        Button(action: open) {
            Group {
                if let image = portrait.image {
                    Image(nsImage: image).resizable().interpolation(.high).scaledToFit()
                        .frame(width: 22, height: 22)
                } else {
                    Image(systemName: "bubble.left").font(.system(size: 14)).foregroundStyle(Color.muted)
                }
            }
            .scaleEffect(hovered && !reduceMotion ? 1.075 : 1)
            .animation(reduceMotion ? nil : .easeOut(duration: 0.11), value: hovered)
            .frame(width: 44, height: 33).contentShape(Rectangle())
        }
        .onHover { hovered = $0 }
        .help(portrait.name).accessibilityLabel(portrait.name)
    }
}

// Schedule only the next visible change, aligned to the reset time.
private struct ResetSchedule: TimelineSchedule {
    let reset: Date

    func entries(from start: Date, mode: TimelineScheduleMode) -> AnySequence<Date> {
        AnySequence(sequence(first: start) { date in
            let seconds = reset.timeIntervalSince(date)
            guard seconds > 0 else { return nil }
            let unit: Double = seconds > 86400 ? 3600 : 60
            return reset.addingTimeInterval(-(ceil(seconds / unit) - 1) * unit)
        })
    }

    static func label(_ seconds: TimeInterval) -> String {
        let minutes = Int(ceil(seconds / 60))
        if minutes >= 1440 {
            let hours = (minutes + 59) / 60
            return "\(hours / 24)d \(hours % 24)h"
        }
        if minutes >= 60 { return "\(minutes / 60)h \(minutes % 60)m" }
        return "\(minutes)m"
    }
}

private struct WeeklyIndicator: View {
    let quota: CodexWeekly?

    var body: some View {
        if let quota, quota.valid(at: Date()) {
            TimelineView(ResetSchedule(reset: quota.expires)) { context in
                if quota.valid(at: context.date) {
                    let left = quota.remaining
                    let reset = quota.reset.formatted(date: .abbreviated, time: .shortened)
                    let countdown = ResetSchedule.label(quota.reset.timeIntervalSince(context.date))
                    Text("Codex \(left)% · \(countdown)")
                        .foregroundStyle(left < 10 ? Color.red : left < 20 ? .orange : .muted)
                        .help("Codex weekly limit · \(left)% remaining · \(100-left)% used\nResets \(reset) (local time)")
                        .accessibilityLabel("Codex weekly limit, \(left)% remaining, resets \(reset)")
                } else { unavailable }
            }
        } else { unavailable }
    }

    @ViewBuilder private var unavailable: some View {
        if let quota, quota.remaining == 0, let at = quota.observedAt {
            let last = Date(timeIntervalSince1970: at).formatted(date: .abbreviated, time: .shortened)
            Text("Codex —").help("Last reported 0% at \(last). Waiting for a new Codex usage update.")
        } else {
            Text("Codex —").help("Weekly limit unavailable. Waiting for the next local Codex update.")
        }
    }
}

struct MenuPanel: View {
    @ObservedObject var model: Model
    @FocusState var searching: Bool
    @ObservedObject var drag: ProjectDrag
    @State private var pendingRestore: String?
    @State private var located: String?
    private func restore(_ project: Project) {
        if model.moveProject(project.id, toDeck: false) { pendingRestore = project.id }
    }

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var scroll: ScrollPosition
    init(model: Model, drag: ProjectDrag) {
        self.model = model
        self.drag = drag
        _scroll = State(initialValue: model.menuOffset > 0 ? ScrollPosition(y: model.menuOffset) : ScrollPosition())
    }
    @State private var scrollY: CGFloat = 0
    private var scrollDirection: Int {
        guard let p = drag.chat?.point ?? drag.point, drag.board.contains(p),
              drag.chat != nil ? drag.peek == nil : drag.index != nil else { return 0 }
        if p.y < drag.board.minY + 22 && scrollY > 0 { return -1 }
        return p.y > drag.board.maxY - 22 ? 1 : 0
    }

    private func colorIndex(_ project: Project) -> Int {
        model.projects.firstIndex { $0.id == project.id } ?? 0
    }

    private var activityBar: some View {
        // Both frames stay measurable, including during fast drops.
        ZStack(alignment: .leading) {
            LaneTarget(deck: false, drag: drag)
            LaneTarget(deck: true, drag: drag)
        }
        .frame(minWidth:144,alignment:.leading)
        .overlay(alignment: .leading) {
            if drag.project == nil {
                HStack(spacing: 4) {
                    ForEach(Activity.toolbar.filter { model.count($0)>0 }, id: \.self) { kind in
                        let tint = Signal(kind.rawValue).color
                        let current = model.menuSpot?.kind == kind
                        Button {
                            drag.dismissPeek()
                            searching = false
                            model.locateMenu(kind)
                        } label: {
                            HStack(spacing: 3) {
                                Image(systemName: kind.symbol).font(.system(size: 11))
                                Text(String(model.count(kind))).font(.allo(11.5,true))
                            }.fixedSize().padding(.horizontal,5).frame(height:24)
                                .foregroundStyle(tint)
                                .background(tint.opacity(current ? 0.23:0.10),in:RoundedRectangle(cornerRadius:7))
                        }.help("Locate · "+kind.title).accessibilityLabel(kind.title+" "+String(model.count(kind)))
                    }
                }.fixedSize()
            }
        }
    }

    private func scrollToMatch() async {
        guard let spot=model.menuSpot else{return}
        drag.dismissPeek()
        // Wait for the expanded two-column layout before scrolling.
        try? await Task.sleep(for:.milliseconds(65))
        guard !Task.isCancelled, model.menuSpot?.token==spot.token,
              let card=drag.cards[spot.target.project],
              let project=model.focus.first(where:{$0.id==spot.target.project}),
              let index=project.sessions.firstIndex(where:{$0.id==spot.target.chat}) else{return}
        let top=card.minY+ProjectDrag.headerHeight+5+CGFloat(index)*44
        if top<drag.board.minY || top+43>drag.board.maxY {
            let y=max(0,scrollY+top+21.5-drag.board.midY)
            withAnimation(reduceMotion ? nil:.easeOut(duration:0.18)) {scroll.scrollTo(y:y)}
        }
    }
    private func menuHeader(_ showCabinet: Bool) -> some View {
        HStack(spacing: 9) {
            Text("at").font(.allo(15, true)).foregroundStyle(.black)
                .frame(width: 25, height: 25).background(.white, in: RoundedRectangle(cornerRadius: 7))
            Text("AgentTempo").font(.allo(16, true))
            activityBar
            Spacer(minLength: 0)
            HStack(spacing: 6) {
                Button {
                    if model.cabinetOpen { model.resetSearch() }
                    else { model.browsingDevices = true; searching = true }
                } label: {
                    Image(systemName: "archivebox").font(.system(size: 13))
                        .foregroundStyle(showCabinet ? Color.sky : Color.muted).frame(width: 19,height: 25)
                }.buttonStyle(.plain).help("Browse projects by computer").accessibilityLabel("Browse projects by computer")
                TextField("Project, device or chat", text: $model.query).textFieldStyle(.plain)
                    .font(.allo(12.5)).focused($searching)
                    .onSubmit {
                        let hits = model.quickFilter.results(model.projects)
                        guard hits.count == 1,let hit = hits.first else {return}
                        if let chat=hit.chat {model.open(chat,fromMenu:true)}
                        else if !hit.project.deck {model.resetSearch();located=hit.id}
                    }
                if showCabinet || !model.query.isEmpty {
                    Button { model.resetSearch(); searching = true } label: { Image(systemName:"xmark.circle.fill") }
                }
                Divider().frame(height: 14)
                Button {
                    searching = false
                    model.showSessions()
                } label: {
                    Text("Sessions").font(.allo(11.5, true))
                        .foregroundStyle(Color(white: 0.84))
                        .padding(.horizontal, 3).frame(height: 26).contentShape(Rectangle())
                }
                .help("Search sessions · ⇧⌘F")
                .disabled(drag.project != nil)
            }.padding(.horizontal, 8).frame(maxWidth: 286).frame(height: 26)
                .background(.white.opacity(0.065), in: RoundedRectangle(cornerRadius: 7))
                .overlay(RoundedRectangle(cornerRadius:7).strokeBorder(searching ? Color.sky.opacity(0.6):.clear).allowsHitTesting(false))
            Tool(icon: model.locked ? "pin.fill" : "pin", label: "Keep panel open", tint: model.locked ? .sky : .muted) { model.locked.toggle() }
            Tool(icon: "arrow.up.right.square", label: "Open full board") {
                model.showBoard()
            }
            Tool(icon:"xmark", label:"Close panel") { model.close() }
        }.padding(.horizontal, 15).frame(height: 49)
    }
    var body: some View {
        let items = model.pendingFocus ?? drag.preview(model.focus)
        let showCabinet = model.cabinetOpen
        VStack(spacing: 0) {
            menuHeader(showCabinet)
            Rectangle().fill(Color.line).frame(height: 1)
            ScrollViewReader { proxy in
                ZStack(alignment: .trailing) {
                    ScrollView {
                        BoardColumns() {
                            ForEach(items) { project in
                                Card(model: model, project: project, index: colorIndex(project), drag: drag)
                                    .id(project.id)
                                    .overlay(RoundedRectangle(cornerRadius: Design.radius).strokeBorder(located == project.id ? Color.sky : .clear, lineWidth: 1.5).allowsHitTesting(false))
                                    .opacity(project.id == drag.flight?.project.id ? 0 : 1)
                                    .overlay {
                                        if project.id == drag.project?.id && drag.index != nil { DropSlot() }
                                    }
                                    .onGeometryChange(for: CGRect.self) { $0.frame(in: .named("panel")) } action: { drag.cards[project.id] = $0 }
                            }
                        }
                        .animation(reduceMotion ? nil : .timingCurve(0.2, 0.75, 0.3, 1, duration: 0.18), value: items.map(\.id))
                        .animation(reduceMotion ? nil : .easeOut(duration: 0.18), value: items.map { $0.sessions.count })
                        .padding(11)
                    }
                    .scrollPosition($scroll)
                    .onScrollGeometryChange(for: CGFloat.self) { $0.contentOffset.y } action: { _, y in if drag.chat == nil { drag.dismissPeek() }
                        scrollY = y
                        model.menuOffset = max(0, y)
                        if var lift = drag.chat {
                            lift.drop = drag.chatDrop(at:lift.point,from:lift.source,grab:lift.grab,model:model)
                            drag.chat = lift
                        } }
                    .onGeometryChange(for: CGRect.self) { $0.frame(in: .named("panel")) } action: { drag.board = $0 }
                    .overlay {
                        if items.isEmpty && drag.project == nil {
                            Text(model.connection == "Connecting…" ? model.connection : "Drag a folder here")
                                .font(.allo(14)).foregroundStyle(Color.muted)
                        }
                    }.background(Color(white: 0.073))
                    .overlay(alignment: .topLeading) {
                        if let id = drag.peek, model.foldedMenu.contains(id),
                           let item = items.first(where: { $0.id == id }), item.sessions.count > 1,
                           let frame = drag.previewFrame(item), drag.flight == nil, !showCabinet {
                            Card(model: model, project: item, index: colorIndex(item), drag: drag,
                                 previewHeight: frame.height)
                                .frame(width: frame.width, height: frame.height)
                                .shadow(color: .black.opacity(0.35), radius: 7)
                                .offset(x: frame.minX - drag.board.minX, y: frame.minY - drag.board.minY)
                                .id(id)
                        }
                    }
                    .onContinuousHover(coordinateSpace: .named("panel")) { phase in
                        if case .active(let pt) = phase, !showCabinet {
                            drag.hoverStack(pt, items: items, folded: model.foldedMenu)
                        } else if showCabinet { drag.dismissPeek() } else { drag.leaveStack() }
                    }
                    if showCabinet {
                        HStack(spacing: 0) {
                            Color.black.opacity(drag.project == nil ? 0.08 : 0)
                                .contentShape(Rectangle())
                                .onTapGesture { model.resetSearch(); searching = false }
                            SearchCabinet(model: model, drag: drag, locate: { id in
                                model.resetSearch()
                                searching = false
                                located = id
                            }, restore: restore)
                            .frame(width: 336)
                            .onGeometryChange(for: CGRect.self) { $0.frame(in: .named("panel")) } action: { drag.cabinet = $0 }
                        }
                        .clipped()
                        // Retain the gesture owner until mouse-up, even after the drawer fades out.
                        .opacity(drag.leftCabinet || model.pendingFocus != nil ? 0 : 1)
                        .animation(reduceMotion ? nil : .easeOut(duration: 0.1), value: drag.leftCabinet)
                    }
                }
                .task(id: scrollDirection) {
                    let direction = scrollDirection
                    guard direction != 0 else { return }
                    while !Task.isCancelled {
                        do { try await Task.sleep(for: .milliseconds(32)) } catch { return }
                        guard drag.chat != nil || drag.project != nil else { return }
                        scroll.scrollTo(y: max(0, scrollY + CGFloat(direction * 12)))
                        if let point = drag.point, let project = drag.project {
                            drag.update(point, source: project, model: model, scrolled: true)
                        }
                    }
                }
                .onChange(of: model.focus.map(\.id)) {
                    if let id = pendingRestore, model.focus.contains(where: { $0.id == id }) {
                        pendingRestore = nil
                        located = id
                    }
                }
                .onChange(of: model.error) { if !model.error.isEmpty { pendingRestore = nil } }
                .task(id: model.menuSpot?.token) { await scrollToMatch() }
                .task(id: located) {
                    guard let id = located else { return }
                    withAnimation(.easeOut(duration: 0.18)) { proxy.scrollTo(id, anchor: .center) }
                    try? await Task.sleep(for: .seconds(1.4))
                    if !Task.isCancelled { located = nil }
                }
            }
            Rectangle().fill(Color.line).frame(height: 1)
            HStack(spacing: 7) {
                Circle().fill(model.connection.hasPrefix("Local") ? Color.jade : .gold).frame(width: 6, height: 6)
                Text(model.connection)
                if !model.error.isEmpty { Text(model.error).foregroundStyle(Color.gold) }
                else if let id = model.undoID {
                    Text("Hidden")
                    Button("Undo") { model.apply(.hide(id, false)) }.foregroundStyle(Color.sky)
                }
                Spacer()
                let feedback = model.refreshButton
                let tint: Color = feedback == .updated ? .jade : feedback == .loading ? .sky : feedback == .idle ? .muted : .gold
                WeeklyIndicator(quota: model.codexWeekly).fixedSize()
                Tool(icon: feedback.display.icon,
                     label: feedback.display.title, tint: tint,
                     hoverTint: feedback == .idle ? .white : tint) { model.manualRefresh() }
                Tool(icon: "power", label: "Quit AgentTempo") { NSApp.terminate(nil) }
            }.font(.allo(12)).foregroundStyle(Color.muted).padding(.horizontal, 14).frame(height: 33)
            .overlay {
                if let portrait = model.menuDot, model.error.isEmpty {
                    MenuDotButton(portrait: portrait, open: model.openMenuDot)
                        .allowsHitTesting(drag.project == nil)
                }
            }
        }
        .buttonStyle(.plain).foregroundStyle(Color(white: 0.95))
        .background(Color(white: 0.101)).clipShape(RoundedRectangle(cornerRadius: 16))
        .overlay(RoundedRectangle(cornerRadius: 16).strokeBorder(.white.opacity(0.17)))
        .coordinateSpace(name: "panel")
        .overlay(alignment: .topLeading) {
            if let lift = drag.chat ?? drag.landing { MenuChatOverlay(model:model,lift:lift) }
            if let flight = drag.flight {
                CarriedCard(model: model, drag: drag, flight: flight, color: colorIndex(flight.project))
                    .id(flight.project.id).allowsHitTesting(false).accessibilityHidden(true)
            }
        }
        .preferredColorScheme(.dark)
        .onAppear { searching = false }
    }
}

private struct DropSlot: View {
    var body: some View {
        Canvas { context, size in
            let border = Path(roundedRect: CGRect(origin: .zero, size: size).insetBy(dx: 0.75, dy: 0.75), cornerRadius: 11)
            context.fill(border, with: .color(.sky.opacity(0.05)))
            context.stroke(border, with: .color(.sky.opacity(0.45)), style: StrokeStyle(lineWidth: 1.5, dash: [5,4]))
            context.clip(to: border)
            var stripes = Path()
            for x in stride(from: CGFloat.zero, to: size.width + size.height, by: 10) {
                stripes.move(to: CGPoint(x: x, y: 0))
                stripes.addLine(to: CGPoint(x: x - size.height, y: size.height))
            }
            context.stroke(stripes, with: .color(.sky.opacity(0.14)), lineWidth: 1)
        }.allowsHitTesting(false)
    }
}

private struct CarriedCard: View {
    let model: Model
    let drag: ProjectDrag
    let flight: ProjectDrag.Flight
    let color: Int
    @Environment(\.accessibilityReduceMotion) private var reduced
    @State private var lifted = false
    @State private var lean = 0.0

    var body: some View {
        let width = max(1, (drag.board.width - 32) / 2)
        let folder = flight.folder
        let storing = folder && !flight.project.deck
        let motion = Animation.timingCurve(0.23, 1, 0.32, 1, duration: 0.16)
        Card(model: model, project: flight.project.onBoard, index: color, drag: drag,
             floating: true, expandedCopy: flight.expanded)
            .frame(width: width).fixedSize(horizontal: false, vertical: true)
            .opacity(folder ? 0 : 1)
            .overlay(alignment: .topLeading) {
                HStack(spacing: 7) {
                    DeviceMark(device: flight.project.device)
                    Text(flight.project.name).font(.allo(13, true)).lineLimit(1)
                }
                    .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 12)
                    .frame(width: storing ? 168 : flight.project.deck ? flight.origin.width : width, height: 36).background(Color(white: 0.15), in: RoundedRectangle(cornerRadius: 9))
                    .overlay(RoundedRectangle(cornerRadius: 9).strokeBorder(Color.sky.opacity(0.6)))
                    .opacity(folder ? 1 : 0)
                    // Keep the enlarged On Deck target visible above the compact folder.
                    .offset(x: storing ? flight.grab.x - 84 : 0, y: storing ? flight.grab.y + 25 : 0)
            }
            .animation(reduced ? nil : motion, value: folder)
            .shadow(color: .black.opacity(flight.arrived ? 0 : 0.36), radius: 10, y: 5)
            // Transform around the actual grab point. Pointer translation is never eased.
            .offset(x: -flight.grab.x, y: -flight.grab.y)
            .scaleEffect(flight.fading && !flight.project.deck ? 0.25 : lifted && !flight.arrived && !folder ? 1.02 : 1, anchor: .topLeading)
            .rotationEffect(.degrees(flight.arrived ? 0 : lean), anchor: .topLeading)
            .opacity(flight.fading ? 0 : 1)
            .offset(x: flight.cursor.x, y: flight.cursor.y)
            .onAppear { if !reduced { withAnimation(motion) { lifted = true } } }
            .task(id: flight.tilt) {
                guard !reduced, !flight.landing else { return }
                withAnimation(.easeOut(duration: 0.08)) { lean = flight.tilt }
                guard !folder else { return }
                do { try await Task.sleep(for: .milliseconds(85)) } catch { return }
                withAnimation(.easeOut(duration: 0.22)) { lean = -1.4 }
            }
    }
}
