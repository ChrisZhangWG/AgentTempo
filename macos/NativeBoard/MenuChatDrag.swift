import SwiftUI

struct MenuChatDrop {
    let project: String
    let before: String?
    let line: CGRect
    let shift: ChatShift?
}

struct MenuChatLift {
    let source: ChatPosition
    let session: Session
    let size: CGSize
    let grab: CGPoint
    var point: CGPoint
    var drop: MenuChatDrop?
    var origin: CGPoint { CGPoint(x:point.x-grab.x,y:point.y-grab.y) }
}

@MainActor extension ProjectDrag {
    func chatDrop(at point: CGPoint, from source: ChatPosition, grab: CGPoint, model: Model) -> MenuChatDrop? {
        guard board.contains(point), let origin = model.focus.first(where: {$0.id == source.project}),
              origin.sessions.contains(where: {$0.id == source.chat}) else { return nil }
        let preview = model.focus.first { $0.id == peek && previewFrame($0)?.contains(point) == true }
        guard let dest = preview ?? model.focus.first(where: {cards[$0.id]?.contains(point) == true}),
              let frame = preview == nil ? cards[dest.id] : previewFrame(dest) else { return nil }
        let rows = dest.sessions
        let folded = preview == nil && model.foldedMenu.contains(dest.id) && rows.count > 1
        let top = preview == nil ? frame.minY + 32 : (previewTop ?? frame.minY + 32)
        var index = min(rows.count, max(0, Int(floor((point.y - top + 22) / 44))))
        if folded { index = rows.count }
        if dest.id == source.project {
            let slot = Int(((point.y - grab.y - top) / 44).rounded())
            guard !folded, let shift = ChatShift(rows,moving:source.chat,proposed:slot) else { return nil }
            let frame = CGRect(x:frame.minX+4,y:top+CGFloat(shift.to)*44,width:frame.width-8,height:43)
            return MenuChatDrop(project:dest.id,before:shift.before(rows),line:frame,shift:shift)
        }
        let y = folded || rows.isEmpty ? frame.maxY - 3 : top + CGFloat(index) * 44 - 1
        let line = CGRect(x:frame.minX+9, y:min(frame.maxY-3,max(frame.minY+2,y)),
                          width:frame.width-18,height:2)
        return MenuChatDrop(project:dest.id,before:index < rows.count ? rows[index].id : nil,line:line,shift:nil)
    }
}

struct MenuChatGesture: ViewModifier {
    @ObservedObject var drag: ProjectDrag
    let model: Model
    let project: String
    let session: Session
    let enabled: Bool
    let index: Int
    @State private var bounds = CGRect.zero
    @Environment(\.accessibilityReduceMotion) private var reduced
    @GestureState private var active = false
    private var source: ChatPosition { ChatPosition(project:project,chat:session.id) }
    func body(content: Content) -> some View {
        let lift = drag.chat
        let local = lift?.source.project == project
        let shift = local ? lift?.drop?.shift : nil
        let moved = shift?.offset(index) ?? 0
        let hidden = lift?.source == source || drag.landing?.source == source
        content.opacity(hidden ? 0 : 1)
            .offset(y: CGFloat(moved)*44)
            .animation(reduced || lift == nil ? nil : .easeOut(duration:0.15), value:moved)
            .onGeometryChange(for:CGRect.self) { $0.frame(in:.named("panel")) } action: { bounds = $0 }
            .highPriorityGesture(DragGesture(minimumDistance:6,coordinateSpace:.named("panel"))
            .updating($active) { _, active, _ in active = true }
            .onChanged { value in
                guard !drag.cancelled, drag.flight == nil, drag.project == nil else { return }
                drag.holdPreview()
                let grab = drag.chat?.grab ?? CGPoint(x:value.startLocation.x-bounds.minX,y:value.startLocation.y-bounds.minY)
                drag.chat = MenuChatLift(source:source,session:session,size:bounds.size,grab:grab,point:value.location,
                    drop:drag.chatDrop(at:value.location,from:source,grab:grab,model:model))
            }
            .onEnded { value in
                guard let lift = drag.chat, lift.source == source else { return }
                let drop = drag.chatDrop(at:value.location,from:source,grab:lift.grab,model:model)
                drag.chat = nil
                drag.hoverStack(value.location,items:model.focus,folded:model.foldedMenu)
                guard !drag.cancelled else { return }
                if !reduced, let drop, drop.shift != nil {
                    drag.land(lift, at:drop.line.origin)
                }
                guard let drop else { return }
                if let shift = drop.shift, shift.from == shift.to { return }
                model.placeChat(source,in:drop.project,before:drop.before)
            }, including:enabled ? .all : .subviews)
            .onChange(of:active) {
                if !active {
                    if drag.chat?.source == source { drag.chat = nil }
                    drag.cancelled = false
                }
            }
            .onDisappear { if active && drag.chat?.source == source { drag.chat = nil } }
    }
}

struct MenuChatOverlay: View {
    let model: Model
    let lift: MenuChatLift
    var body: some View {
        ZStack(alignment:.topLeading) {
            if lift.drop?.shift == nil, let line = lift.drop?.line {
                Capsule().fill(Color.sky).frame(width:line.width,height:line.height)
                    .offset(x:line.minX,y:line.minY)
            }
            SessionRow(model:model,project:lift.source.project,session:lift.session)
                .frame(width:lift.size.width,height:lift.size.height)
                .background(Color(white:0.18),in:RoundedRectangle(cornerRadius:8))
                .shadow(color:.black.opacity(0.32),radius:7,y:3)
                .offset(x:lift.origin.x,y:lift.origin.y)
        }.allowsHitTesting(false).accessibilityHidden(true)
    }
}
