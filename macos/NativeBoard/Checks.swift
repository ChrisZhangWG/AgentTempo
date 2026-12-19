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
        let sampleQuota = try JSONDecoder().decode(MenuIndex.self, from: Data(#"{"codexWeekly":{"remaining":38,"resetsAt":2000000000}}"#.utf8))
        try await check("weekly quota expires at reset"){
            sampleQuota.codexWeekly?.remaining == 38 &&
            sampleQuota.codexWeekly?.valid(at: Date(timeIntervalSince1970:1999999999)) == true &&
            sampleQuota.codexWeekly?.valid(at: Date(timeIntervalSince1970:2000000000)) == false
        }
        guard let active=window else{throw URLError(.badURL)}
        Gesture.send(active,.leftMouseDown,Pt(x:268,y:26))
        Gesture.send(active,.leftMouseUp,Pt(x:268,y:26))
        try await check("toolbar hit"){c.searching}
        c.toggleFind(false)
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
        let library=SessionLibrary(c,nil)
        library.search.stringValue=row.name
        library.local()
        try await check("history search"){library.rows.contains{$0.id==row.id}}
        let target=model.focus.first{$0.id != id && !$0.sessions.contains(where:{$0.id==row.id})}!
        model.apply(.attach(target.id,row.id))
        try await check("attach existing session"){c.session(target.id,row.id) != nil && second.focus==self.model.focus}
        model.apply(.alerts("balanced"))
        try await check("alerts persist"){self.model.mode=="balanced" && second.mode=="balanced"}
        model.apply(.alerts("quiet"))
        try await check("quiet"){self.model.mode=="quiet"}
        var opened:URL?
        model.openChat={url in opened=url;return true}
        c.activate(.row(id,row.id),2)
        try await check("open exact chat"){opened?.lastPathComponent==row.id && c.session(id,row.id)?.unread==false}
        model.checkFolders()
        try await check("folder availability"){self.model.focus.contains{self.model.availability[$0.id]=="Ready"}}
        let ready=model.focus.first{model.availability[$0.id]=="Ready"}!
        opened=nil
        c.activate(.projectTool(ready.id,"plus.bubble"))
        try await check("isolated new chat"){opened?.lastPathComponent=="11111111-1111-4111-8111-111111111111"}
        let moving=group.sessions.last!
        try await model.api.change(.moveRow(moving.id,group.id,id))
        model.refresh()
        try await check("move session across projects"){c.session(id,moving.id) != nil && c.session(group.id,moving.id)==nil}
        let primary=self.model.focus
        let frame=window?.frame
        weak var oldWindow=window
        window?.close()
        try await check("window size retained"){(oldWindow as? WorkspaceWindow)?.originalFrame==frame}
        try await check("native window released"){self.canvas==nil && self.window==nil}
        show()
        try await check("reopen synced"){self.canvas != nil && self.window?.frame==frame && self.model.focus==primary}
    }
}
#endif
