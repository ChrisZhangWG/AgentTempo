import Foundation

struct ChatPosition: Hashable {
    let project: String
    let chat: String
}

struct ChatSpotlight {
    let token = UUID()
    let kind: Activity?
    let matches: Set<ChatPosition>
    let target: ChatPosition

    static func positions(in projects: [Project], matching kind: Activity? = nil) -> [ChatPosition] {
        projects.filter { !$0.deck }.flatMap { project in
            project.sessions.compactMap { session -> ChatPosition? in
                guard kind?.includes(session) != false else { return nil }
                return ChatPosition(project: project.id, chat: session.id)
            }
        }
    }

    static func locate(_ kind: Activity, in projects: [Project], after previous: ChatSpotlight?) -> ChatSpotlight? {
        let rows = positions(in: projects, matching: kind)
        guard !rows.isEmpty else { return nil }
        var index = 0
        if previous?.kind == kind, let last = previous?.target, let i = rows.firstIndex(of: last) {
            index = (i + 1) % rows.count
        }
        return ChatSpotlight(kind: kind, matches: Set(rows), target: rows[index])
    }
}

extension Model {
    var foldedMenu: Set<String> { collapsedMenuProjects.subtracting(menuRevealed) }

    func locateMenu(_ kind: Activity) {
        guard let spot = ChatSpotlight.locate(kind, in: focus, after: lastMenuSpot) else { return }
        resetSearch()
        lastMenuSpot = spot
        revealMenu(spot)
    }

    func revealMenu(_ spot: ChatSpotlight) {
        let ids = Set(spot.matches.map(\.project)).intersection(collapsedMenuProjects)
        if !ids.isEmpty { menuRevealed.formUnion(ids) }
        menuSpot = spot
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(2))
            if self?.menuSpot?.token == spot.token { self?.menuSpot = nil }
        }
    }

    func acceptProjects(_ next: [Project]) {
        guard next != projects else { return }
        let old = Set(ChatSpotlight.positions(in: projects))
        let current = ChatSpotlight.positions(in: next)
        let first = projects.isEmpty && !hasLoadedProjects
        hasLoadedProjects = true
        let addedRemote = next.contains { item in
            item.device.remote && !item.deck && !projects.contains(where:{$0.id==item.id && !$0.deck})
        }
        projects = next
        if addedRemote {checkFolders()}
        guard !first else { return }
        menuArrivals.formIntersection(current)
        menuArrivals.formUnion(current.filter { !old.contains($0) })
        showArrivals()
    }

    func showArrivals() {
        guard menuPresented, !cabinetOpen, !menuArrivals.isEmpty,
              let target = ChatSpotlight.positions(in: focus).last(where: {menuArrivals.contains($0)}) else {return}
        revealMenu(ChatSpotlight(kind: nil, matches: menuArrivals, target: target))
        menuArrivals.removeAll()
    }

    func closeMenuSpotlight() {
        menuPresented = false
        menuSpot = nil
        lastMenuSpot = nil
        if !menuRevealed.isEmpty { menuRevealed.removeAll() }
    }
}

extension BoardCanvas {
    func isFolded(_ id:String) -> Bool { stacked.contains(id) && !revealed.contains(id) }

    func locateActivity(_ kind:Activity) {
        guard let spot=ChatSpotlight.locate(kind,in:focus,after:lastSpot) else{return}
        if searching {toggleFind(false)}
        peek=nil
        lastSpot=spot
        spotlight=spot
        revealed.formUnion(Set(spot.matches.map(\.project)).intersection(stacked))
        let layout=layoutCards(focus)
        if let slot=layout.first(where:{$0.project.id==spot.target.project}),
           let i=slot.project.sessions.firstIndex(where:{$0.id==spot.target.chat}) {
            let y=slot.frame.minY+46+CGFloat(i)*Design.row
            if y<56 || y+Design.row>bounds.height-6 {
                scroll=max(0,min(maxScroll,scroll+y-bounds.height/2))
            }
        }
        needsDisplay=true
        DispatchQueue.main.asyncAfter(deadline:.now()+2) { [weak self] in
            guard let self,spotlight?.token==spot.token else{return}
            spotlight=nil
            needsDisplay=true
        }
    }
}
