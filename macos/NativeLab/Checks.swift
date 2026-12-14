#if LAB_TEST
import AppKit
@MainActor extension Desktop {
    func verify() async throws {
        guard let c=canvas,let first=model.focus.first,let row=first.sessions.first,model.focus.count>2,let deck=model.projects.first(where:{$0.deck}) else {throw URLError(.badServerResponse)}
        let id=first.id
        func check(_ label:String,_ ok:()->Bool) async throws{
            for _ in 0..<90 {
                if ok(){print("PASS",label);return}
                try await Task.sleep(for:.milliseconds(45))
            }
            print("FAIL",label,model.error);throw URLError(.timedOut)
        }
        c.toggleFind(true);c.query=deck.name
        try await check("project search"){c.matches.contains{$0.id==deck.id}}
        c.locate(deck.id)
        try await check("locate in cabinet"){c.deck && c.project(deck.id)?.deck==true}
        c.pressed = .project(deck.id);c.origin=Pt(x:1020,y:130);c.dragTo(Pt(x:80,y:73));c.cancel()
        try await check("cancel drag"){c.drag==nil && c.project(deck.id)?.deck==true}
        c.pressed = .project(deck.id);c.dragTo(Pt(x:80,y:73));c.finish()
        try await check("restore at first slot"){self.model.focus.first?.id==deck.id}
        c.store(deck.id);try await check("store"){c.project(deck.id)?.deck==true}
        c.activate(.action(id,row.id,"pin"))
        try await check("pin"){c.session(id,row.id)?.pinned != row.pinned}
        c.activate(.action(id,row.id,"pin"))
        try await check("unpin"){c.session(id,row.id)?.pinned == row.pinned}
        c.activate(.action(id,row.id,"eye.slash"))
        try await check("hide"){c.session(id,row.id)==nil}
        c.activate(.undo)
        try await check("undo"){c.session(id,row.id) != nil}
        c.activate(.status(id,row.id))
        try await check("status"){c.session(id,row.id)?.unread != row.unread}
        c.activate(.status(id,row.id))
        try await check("read sync"){c.session(id,row.id)?.unread==row.unread}
        let second=Model(api:Service(port:Int(CommandLine.arguments[1].split(separator:":").last!)!))
        second.start()
        try await check("second client"){second.focus==self.model.focus}
        c.pressed = .project(id);c.origin=Pt(x:80,y:89)
        c.dragTo(Pt(x:850,y:540));c.finish()
        try await check("cross column"){self.model.focus.last?.id==id && second.focus==self.model.focus}
        c.activate(.projectTool(id,"rectangle.stack"));c.showProject(id)
        try await check("stack and sheet"){c.stacked.contains(id) && c.detail==id}
        c.cancel()
        for i in 0..<4 {c.setTheme(i);c.displayIfNeeded()}
        print("PASS four themes")
        guard let group=model.focus.first(where:{$0.sessions.filter{!$0.pinned}.count>=2}) else {throw URLError(.badURL)}
        do {
            let last=group.sessions.last!
            model.apply(.linkRow(group.id,last.id,group.sessions.first(where:{!$0.pinned})!.id))
            try await check("session order persisted"){c.project(group.id)?.sessions.first(where:{!$0.pinned})?.id==last.id && second.focus==self.model.focus}
        }
    }
}
#endif
