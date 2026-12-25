#if LAB_TEST
import AppKit
import SQLite3
@MainActor extension Desktop {
    private func verifyCabinets(_ canvas: BoardCanvas) async throws {
        let host = "remote-ssh-discovered:windows-demo"
        let root = "ssh://remote-ssh-discovered%3Awindows-demo/d:/work/paper"
        let folder = CatalogFolder(id:"ssh-folder-example",name:"Paper",root:root)
        let remote = Project(id:folder.key, name:folder.name, deck:true, sessions:[],
                             device:ProjectDevice(root:root,online:[host:true]), discovery:folder)
        let local = Project(id:"paper",name:"Paper",deck:true,sessions:[])
        let saved = model.projects
        let oldDeck = canvas.deck
        defer { model.projects = saved; canvas.deck = oldDeck; canvas.sync() }
        model.projects = [local,remote] + saved.filter { !$0.deck }
        canvas.deck = true
        canvas.sync()
        canvas.displayIfNeeded()
        guard remote.onBoard.device.name == "Windows", remote.onBoard.device.offline == false,
              ProjectDevice(root:root).offline, canvas.deckRows.count == 4,
              QuickFind("windows paper").results([local,remote]).map(\.id) == [remote.id] else {throw URLError(.badURL)}
        canvas.activate(.cabinet(host))
        guard canvas.deckRows.count == 3 else {throw URLError(.badURL)}
        canvas.locate(remote.id)
        guard canvas.deckRows.count == 4 else {throw URLError(.badURL)}
        canvas.displayIfNeeded()
        if let rep = canvas.bitmapImageRepForCachingDisplay(in:canvas.bounds) {
            canvas.cacheDisplay(in:canvas.bounds,to:rep)
            try rep.representation(using:.png,properties:[:])?.write(to:Bundle.main.bundleURL.appendingPathComponent("devices.png"))
        }
        let state = try await model.api.get("v1/core/state")
        guard var copy = state["state"] as? Object else { throw URLError(.cannotParseResponse) }
        try folder.register(in:&copy,sessions:["example"])
        try folder.register(in:&copy,sessions:[])
        let parsed = try JSONDecoder().decode(MenuState.self,from:JSONSerialization.data(withJSONObject:copy))
        guard parsed.workstreams.items.filter({$0.id == folder.key}).count == 1,
              parsed.overview.selectedThreads?[folder.key] == ["example"] else {throw URLError(.badURL)}
        print("PASS independent device cabinets, locate, offline, registration and mixed board")
    }

    func verify() async throws {
        guard let c=canvas,let first=model.focus.first,let row=first.sessions.first,model.focus.count>2,let deck=model.projects.first(where:{$0.deck}) else {throw URLError(.badServerResponse)}
        guard let app=NSApp.delegate as? MenuApp,await app.checkMenuDot() else{print("FAIL menu Dot");throw URLError(.badURL)}
        print("PASS menu Dot opens once and dismisses without board changes")
        guard await app.checkMenuSwitch() else {print("FAIL menu switching");throw URLError(.badURL)}
        print("PASS menu closes after pointer leaves")
        guard await app.checkButtonHover() else {print("FAIL button hover");throw URLError(.badURL)}
        print("PASS menu hover opens on target display and ignores fly-by")
        try await verifyCabinets(c)
        let id=first.id
        func check(_ label:String,_ ok:()->Bool) async throws{
            for _ in 0..<90 {
                if ok(){print("PASS",label);return}
                try await Task.sleep(for:.milliseconds(45))
            }
            print("FAIL",label,model.error);throw URLError(.timedOut)
        }
        let sample=Session(id:"ABC-456",name:"[https://example.org](https://example.org) 设计检查",host:nil,state:"running",completed:0,task:"verify release",pinned:true,unreadSince:nil)
        let group=Project(id:"alpha",name:"Alpha",deck:false,sessions:[sample])
        let twin=Project(id:"twin",name:"Twin",deck:false,sessions:[sample])
        let stored=Project(id:"stored",name:"Stored",deck:true,sessions:[sample])
        try await check("activity counts match unique chats, exclude On Deck"){
            Model.tally([group,twin,stored]) == [.running:1,.pinned:1] && QuickFind("is:running").results([stored,group,twin]).map(\.id)==["alpha"]
        }
        try await check("quick find combines project, Chinese title, preview and ID"){
            QuickFind("alpha 设计 RELEASE abc-456").results([group]).first?.chat==sample && sample.displayTitle=="设计检查"
        }
        try await check("menu search respects status and keyword"){
            group.matching(QuickFind("is:unread"))==nil && group.matching(QuickFind("is:pinned verify"))==group
        }
        c.activate(.activity(.running))
        try await check("board activity picker"){
            c.searching && c.matches.count==model.count(.running) && c.matches.allSatisfy{$0.chat?.state=="running"}
        }
        c.displayIfNeeded()
        if let rep=c.bitmapImageRepForCachingDisplay(in:c.bounds){
            c.cacheDisplay(in:c.bounds,to:rep)
            try rep.representation(using:.png,properties:[:])?.write(to:Bundle.main.bundleURL.appendingPathComponent("quick.png"))
        }
        c.activate(.activity(.running))
        try await check("toggle filter restores project list"){c.activityFilter==nil && c.matches.count==model.projects.count}
        c.toggleFind(false)
        c.displayIfNeeded()
        let savedStacks=c.stacked
        c.stacked.formUnion(model.focus.map(\.id))
        c.displayIfNeeded()
        guard let chip=c.regions.first(where:{$0.1 == .locateActivity(.unread)})?.0,let win=window else{throw URLError(.badURL)}
        for action in [NSEvent.EventType.leftMouseDown,.leftMouseUp] {Gesture.send(win,action,Pt(x:chip.midX,y:chip.midY))}
        c.displayIfNeeded()
        try await check("Green check highlights only unread results"){
            !c.searching && !Activity.toolbar.contains(.completed) &&
            Set(c.spotlight?.matches.map(\.chat) ?? []) == Set(model.focus.flatMap(\.sessions).filter{$0.state=="unread"}.map(\.id)) &&
            c.spotlight?.matches.allSatisfy{!c.isFolded($0.project)}==true && c.stacked==savedStacks.union(model.focus.map(\.id))
        }
        if let rep=c.bitmapImageRepForCachingDisplay(in:c.bounds){
            c.cacheDisplay(in:c.bounds,to:rep)
            try rep.representation(using:.png,properties:[:])?.write(to:Bundle.main.bundleURL.appendingPathComponent("board-highlight.png"))
        }
        c.stacked=savedStacks;c.revealed.removeAll();c.spotlight=nil;c.lastSpot=nil;c.needsDisplay=true
        let isolated=Model(api:model.api)
        isolated.acceptProjects([group]);isolated.collapsedMenuProjects=["alpha"]
        let added=Session(id:"later",name:"New",host:nil,state:"running",completed:0,task:"",pinned:false,unreadSince:nil)
        let changed=Project(id:"alpha",name:"Alpha",deck:false,sessions:[sample,added])
        isolated.acceptProjects([changed]);isolated.menuPresented=true;isolated.showArrivals()
        try await check("new linked chat appears on next menu open even when folded"){
            isolated.menuSpot?.target.chat=="later" && isolated.foldedMenu.isEmpty && isolated.focus.first==changed
        }
        isolated.closeMenuSpotlight()
        try await check("menu close restores previous stack settings"){isolated.foldedMenu==["alpha"]}
        // Compare the rendered drag image against an ordinary folded card.
        do {
            let fixture=Project(id:"stack-check",name:"Research notes",deck:false,sessions:[
                Session(id:"first",name:"Reading list",host:nil,state:"unread",completed:0,task:"Review the latest articles",pinned:true,unreadSince:1),
                Session(id:"second",name:"Another chat",host:nil,state:"unread",completed:0,task:"",pinned:false,unreadSince:1)])
            let saved=model.projects, folds=c.stacked
            defer {c.cancel();model.projects=saved;c.stacked=folds;c.sync()}
            model.projects=[fixture]
            let frame=Rect(x:22,y:70,width:c.columnWidth,height:Design.header)
            let start=Pt(x:frame.midX,y:frame.midY)
            let drag=DragItem(id:fixture.id,start:start,source:frame,point:Pt(x:frame.midX,y:150))
            c.drag=drag
            c.lift(drag)
            guard let image=c.carry?.picture else{throw URLError(.badURL)}
            c.stacked.insert(fixture.id)
            let expected=CarryView(NSSize(width:c.columnWidth,height:c.height(fixture))){rect in
                c.recording=false
                defer {c.recording=true}
                c.card(Slot(project:fixture,frame:rect,col:0),floating:true)
            }
            guard let bytes=image.tiffRepresentation,let rep=NSBitmapImageRep(data:bytes),
                  let png=rep.representation(using:.png,properties:[:]) else{throw URLError(.badURL)}
            try png.write(to:Bundle.main.bundleURL.appendingPathComponent("stack.png"))
            try await check("drag matches folded card pixels"){bytes==expected.picture.tiffRepresentation && image.size.height==Design.row+65}
        }
        let oldOpen=model.openChat
        var quickLinks=[URL]()
        model.openChat={quickLinks.append($0);return true}
        if let chat=model.focus.flatMap(\.sessions).first(where:{!$0.unread}) {
            c.toggleFind(true);c.query=chat.id
            let hit=c.matches.first{$0.chat?.id==chat.id}
            if let hit {c.activate(.result(hit.id,hit.chat?.id))}
            try await check("chat ID opens correct Codex URL"){!c.searching && quickLinks.first==chat.link}
        }
        model.openChat=oldOpen
        try await check("menu pulse, waiting, reduced motion, unread and idle"){app.checkIndicator()}
        let sampleQuota = try JSONDecoder().decode(MenuIndex.self, from: Data(#"{"codexWeekly":{"remaining":38,"resetsAt":2000000000}}"#.utf8))
        let zero = CodexWeekly(remaining:0,resetsAt:2000000000,observedAt:1999800000)
        let resetQuota = CodexWeekly(remaining:100,resetsAt:2000404800,observedAt:1999800000)
        try await check("old zero expires before scheduled reset and fresh quota wins"){
            zero.valid(at:Date(timeIntervalSince1970:1999800899)) &&
            !zero.valid(at:Date(timeIntervalSince1970:1999800900)) &&
            resetQuota.valid(at:Date(timeIntervalSince1970:1999800900)) &&
            !CodexWeekly(remaining:0,resetsAt:2000000000,observedAt:nil).valid(at:Date(timeIntervalSince1970:1999800900))
        }
        try await check("weekly quota expires at reset"){
            sampleQuota.codexWeekly?.remaining == 38 &&
            sampleQuota.codexWeekly?.valid(at: Date(timeIntervalSince1970:1999999999)) == true &&
            sampleQuota.codexWeekly?.valid(at: Date(timeIntervalSince1970:2000000000)) == false
        }
        guard let active=window else{throw URLError(.badURL)}
        c.displayIfNeeded()
        guard let button=c.regions.first(where:{$0.1 == .refresh})?.0 else{throw URLError(.badURL)}
        try await check("Windows status follows Windows hosts and reconnects"){
            let hosts = ["remote-ssh-discovered:windows-test":true,"remote-ssh-discovered:other":false]
            return WindowsStatus(connection:"Local · SSH offline",hosts:hosts) == .online &&
                WindowsStatus(connection:"Reconnecting…",hosts:hosts) == .connecting &&
                WindowsStatus(connection:"Offline",hosts:hosts) == .offline &&
                WindowsStatus(connection:"Local · SSH offline",hosts:["windows":false]) == .offline &&
                WindowsStatus(connection:"Local",hosts:[:]) == .offline
        }
        try await check("refresh follows last theme directly"){
            guard let last=c.regions.first(where:{$0.1 == .theme(1)})?.0 else{return false}
            return abs(button.minX-last.maxX-8)<0.5 && abs(c.bounds.width-button.maxX-14)<0.5
        }
        for type in [NSEvent.EventType.leftMouseDown,.leftMouseUp] {
            Gesture.send(active,type,Pt(x:button.midX,y:button.midY))
        }
        try await check("refresh starts immediately"){model.feedback == .loading}
        try await check("refresh returns result"){model.feedback == .updated || model.feedback == .localOnly}
        try await check("refresh resets"){model.feedback == .idle}
        let original=model.projects
        let running=Session(id:"run",name:"Running",host:nil,state:"running",completed:0,task:"Test",pinned:false,unreadSince:nil)
        model.projects=[Project(id:"sample",name:"Sample",deck:false,sessions:[running])]
        c.sync();c.displayIfNeeded()
        func spins()->[CALayer] {c.layer?.sublayers?.filter{$0.animation(forKey:"spin") != nil} ?? []}
        if !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
            try await check("running row has one animated arc"){spins().count==1}
            let arc=spins().first
            c.sync();c.displayIfNeeded()
            try await check("refresh reuses animated arc"){spins().count==1 && spins().first===arc}
        }
        c.sync()
        try await check("unchanged board skips invalidation"){!c.needsDisplay}
        let done=Session(id:"run",name:"Done",host:nil,state:"completed",completed:0,task:"Updated",pinned:false,unreadSince:nil)
        model.projects=[Project(id:"sample",name:"Sample",deck:false,sessions:[done])]
        c.sync();c.displayIfNeeded()
        try await check("same-size update refreshes row and read action"){
            c.slots.first?.project.sessions.first==done && spins().isEmpty &&
                c.regions.contains{$0.1 == .status("sample","run")}
        }
        model.projects=[];c.sync();c.displayIfNeeded()
        try await check("removed rows release animated arcs"){spins().isEmpty}
        model.projects=original;c.sync();c.displayIfNeeded()
        let unreachable=Model(api:Service(port:65534))
        unreachable.manualRefresh()
        try await check("offline refresh warns"){unreachable.feedback == .failed}
        c.scroll=c.maxScroll;c.needsDisplay=true;c.displayIfNeeded()
        let dot=Pt(x:c.bounds.midX,y:c.bounds.height-40)
        try await check("Dot reachable below cards"){c.at(dot) == .dot && !c.slots.contains{$0.frame.intersects(c.dotRegion)}}
        c.scroll=0;c.needsDisplay=true;c.displayIfNeeded()
        let searchPoint=Pt(x:c.searchButton.midX,y:c.searchButton.midY)
        try await check("compact search and adjacent workspaces"){
            c.searchButton.minX==425 && c.searchButton.width<=40 && c.at(searchPoint) == .find &&
            c.at(Pt(x:239,y:26)) == .boardTab && c.at(Pt(x:315,y:26)) == .reader && c.at(Pt(x:387,y:26)) == .writer
        }
        Gesture.send(active,.leftMouseDown,searchPoint)
        Gesture.send(active,.leftMouseUp,searchPoint)
        try await check("toolbar hit"){c.searching}
        c.displayIfNeeded()
        try await check("Dot disabled during search"){c.at(dot) != .dot}
        let paneX=c.bounds.midX
        c.activate(.projects)
        c.query=deck.name;c.search.stringValue=deck.name
        try await check("projects inside search"){c.projectsOnly && c.matches.contains{$0.id==deck.id} && c.matches.allSatisfy{$0.chat==nil}}
        c.activate(.find)
        c.query=row.id;c.search.stringValue=row.id
        try await check("combined session results"){c.matches.contains{$0.chat?.id==row.id}}
        c.displayIfNeeded()
        Gesture.send(active,.leftMouseDown,Pt(x:paneX+180,y:126))
        Gesture.send(active,.leftMouseUp,Pt(x:paneX+180,y:126))
        try await check("history inherits query"){c.library?.panel.sheetParent===active && c.library?.search.stringValue==row.id}
        guard let sheet=c.library else{throw URLError(.badURL)}
        sheet.modes.selectItem(at:2);sheet.modeChanged()
        sheet.search.stringValue=String(repeating:"a",count:301)
        sheet.go.performClick(nil)
        try await check("AI length guard"){sheet.status.stringValue==SearchFailure.length.rawValue}
        sheet.presentResults(["searchedBy":"local","fallbackReason":"quota","results":[["id":row.id,"title":row.name,"snippet":"Local message"]]])
        try await check("quota fallback shows indexed results with project action"){
            sheet.rows.first?.id==row.id && sheet.add.isEnabled && sheet.submit.isEnabled &&
            sheet.modes.indexOfSelectedItem==1 && sheet.status.stringValue=="API quota exhausted · 1 local"
        }
        sheet.modes.selectItem(at:3)
        sheet.presentResults(["searchedBy":"openai-api","results":[["id":row.id,"sessionTitle":row.name,"summary":"AI summary"]]])
        try await check("AI mode recovers on explicit retry"){sheet.rows.first?.context=="AI summary" && sheet.modes.indexOfSelectedItem==3}
        sheet.dismiss()
        try await check("close search"){c.library==nil}
        c.toggleFind(true);c.query=deck.name
        try await check("project search"){c.matches.contains{$0.id==deck.id}}
        func projectResultPoint() throws -> Pt {
            c.displayIfNeeded()
            guard let r=c.regions.first(where:{$0.1 == .result(deck.id,nil)})?.0 else{throw URLError(.badURL)}
            return Pt(x:r.minX+60,y:r.midY)
        }
        let point=try projectResultPoint()
        Gesture.send(active,.leftMouseDown,point)
        Gesture.send(active,.leftMouseUp,point)
        try await check("single click selects project without side panel"){c.searching && !c.deck && c.project(deck.id)?.deck==true}
        Gesture.send(active,.leftMouseDown,point,2)
        Gesture.send(active,.leftMouseUp,point,2)
        if !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
            try await check("restoration starts a Dot flight"){c.dotFlight != nil && c.flyingProject==deck.id}
        }
        try await check("double click restores directly to board"){!c.searching && !c.deck && c.highlight==deck.id && self.model.focus.last?.id==deck.id}
        try await check("Dot animation releases card"){c.dotFlight==nil && c.flyingProject==nil}
        let order=model.focus.map(\.id)
        c.toggleFind(true);c.query=deck.name
        c.activate(.result(deck.id,nil),2)
        try await check("existing project stays in place"){!c.deck && !c.searching && self.model.focus.map(\.id)==order}
        c.store(deck.id)
        try await check("prepare search drag"){c.project(deck.id)?.deck==true}
        c.notice="";c.scroll=0
        c.toggleFind(true);c.activate(.projects);c.query=deck.name
        let start=try projectResultPoint()
        Gesture.send(active,.leftMouseDown,start)
        Gesture.send(active,.leftMouseDragged,Pt(x:80,y:73))
        try await check("search drag enters board"){c.drag?.fromSearch==true && c.carry != nil && !c.searching && !c.deck}
        Gesture.send(active,.leftMouseUp,Pt(x:-25,y:73))
        try await check("cancel search drop outside"){c.drag==nil && c.project(deck.id)?.deck==true && self.model.pendingFocus==nil}
        c.toggleFind(true);c.query=deck.name
        let again=try projectResultPoint()
        Gesture.send(active,.leftMouseDown,again)
        Gesture.send(active,.leftMouseDragged,Pt(x:80,y:73))
        Gesture.send(active,.leftMouseUp,Pt(x:80,y:73))
        try await check("search drop completes"){c.dotFlight==nil}
        try await check("search drop at first slot"){self.model.focus.first?.id==deck.id && !c.deck}
        c.displayIfNeeded()
        guard let sourceFrame=c.slots.first(where:{$0.project.id==deck.id})?.frame else{throw URLError(.badURL)}
        let from=Pt(x:sourceFrame.minX+45,y:sourceFrame.minY+18)
        let to=Pt(x:c.dotDrop.minX+42,y:c.dotDrop.minY+22)
        let savedFold=c.stacked
        Gesture.send(active,.leftMouseDown,from)
        Gesture.send(active,.leftMouseDragged,Pt(x:c.bounds.maxX-18,y:185))
        try await check("project drag folds immediately without saving a fold"){
            c.carry?.frame.width==sourceFrame.width && c.carry?.frame.height==c.height(deck,folded:true) &&
            c.stacked==savedFold && c.dotPocket.width>=sourceFrame.width && c.dotPocket.height>=Design.row+65
        }
        try await check("right edge stays a board column"){c.drag?.onDeck==false && c.drag?.column==c.columns-1}
        c.cancel()
        try await check("cancel storage"){c.stacked==savedFold && c.carry==nil && c.project(deck.id)?.deck==false}
        c.displayIfNeeded()
        Gesture.send(active,.leftMouseDown,from)
        let full=c.dotDrop
        let approach=(0...60).map { step in
            Pt(x:full.midX,y:53+(full.minY-53)*CGFloat(step)/60)
        }
        let sizes=approach.map { c.drawerFrame(at:$0,reduceMotion:false) }
        try await check("drawer grows monotonically to fixed drop area"){
            sizes.last==full && sizes.first!.height<=67 && sizes.allSatisfy{$0.midX==full.midX && $0.maxY==full.maxY} &&
            zip(sizes,sizes.dropFirst()).allSatisfy{$0.width<=$1.width && $0.height<=$1.height}
        }
        try await check("drawer growth reverses and respects reduced motion"){
            c.drawerFrame(at:approach[0],reduceMotion:true)==full &&
            c.drawerFrame(at:Pt(x:full.maxX+100,y:full.midY),reduceMotion:false).width<full.width
        }
        for step in [0,33,47,33,0] {
            Gesture.send(active,.leftMouseDragged,approach[step])
            c.displayIfNeeded()
            if let rep=c.bitmapImageRepForCachingDisplay(in:c.bounds){
                c.cacheDisplay(in:c.bounds,to:rep)
                try rep.representation(using:.png,properties:[:])?.write(to:Bundle.main.bundleURL.appendingPathComponent("growth-\(step).png"))
            }
        }
        Gesture.send(active,.leftMouseDragged,Pt(x:c.dotHome.midX,y:c.dotHome.midY))
        try await check("Dot still accepts the project"){c.drag?.onDeck==true}
        Gesture.send(active,.leftMouseDragged,Pt(x:c.dotDrop.maxX-35,y:to.y))
        try await check("far right of drawer accepts project"){c.drag?.onDeck==true}
        Gesture.send(active,.leftMouseDragged,Pt(x:to.x,y:c.dotDrop.minY-12))
        try await check("moving above drawer cancels storage"){
            c.drag?.onDeck==false && c.carry.map{$0.frame.midY<c.dotDrop.minY}==true
        }
        try await check("leaving drawer releases tracking"){c.carry?.docking==false}
        Gesture.send(active,.leftMouseDragged,Pt(x:to.x,y:c.dotDrop.minY-155))
        c.displayIfNeeded()
        if let rep=c.bitmapImageRepForCachingDisplay(in:c.bounds){
            c.cacheDisplay(in:c.bounds,to:rep)
            try rep.representation(using:.png,properties:[:])?.write(to:Bundle.main.bundleURL.appendingPathComponent("drawer.png"))
        }
        let entry=Pt(x:to.x,y:c.dotDrop.minY-1)
        Gesture.send(active,.leftMouseDragged,entry)
        let before=c.carry?.frame.origin
        Gesture.send(active,.leftMouseDragged,to)
        if !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
            try await check("no jump at drawer boundary"){c.carry?.frame.origin==before && c.carry?.docking==true}
            try await check("card travels through intermediate positions"){c.carry?.frame.origin != before && c.carry?.docking==true}
            let mid=c.carry?.frame.origin
            Gesture.send(active,.leftMouseDragged,entry)
            try await check("reverse from current frame"){c.carry?.frame.origin==mid && c.drag?.onDeck==false}
            Gesture.send(active,.leftMouseDragged,to)
        }
        try await check("drawer easing ends"){c.carry?.docking==false}
        c.displayIfNeeded()
        try await check("Dot accepts project and shows folder"){c.drag?.onDeck==true && c.carry.map{c.dotPocket.contains($0.frame)}==true && c.at(to) != .dot}
        if let rep=c.bitmapImageRepForCachingDisplay(in:c.bounds){
            c.cacheDisplay(in:c.bounds,to:rep)
            try rep.representation(using:.png,properties:[:])?.write(to:Bundle.main.bundleURL.appendingPathComponent("store.png"))
        }
        Gesture.send(active,.leftMouseUp,to)
        if !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
            try await check("storage starts a Dot flight"){c.dotFlight != nil && c.flyingProject==deck.id}
        }
        try await check("drop on Dot stores and clears"){c.project(deck.id)?.deck==true && c.drag==nil && c.carry==nil && c.stacked==savedFold}
        try await check("landing released"){!c.subviews.contains{$0 is CarryView}}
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
        try await check("expanded indicator"){c.foldSymbol(id)=="chevron.down"}
        c.activate(.projectTool(id,"rectangle.stack"));c.showProject(id)
        try await check("folded indicator"){c.foldSymbol(id)=="chevron.right"}
        try await check("stack and sheet"){c.stacked.contains(id) && c.detail==id}
        c.cancel()
        for i in Design.palettes.indices {c.setTheme(i);c.displayIfNeeded()}
        try await check("only Light and Dark, retired themes use Light"){
            Design.names == ["Light","Dark"] && Design.palettes.count == 2 &&
            [0,1,2,3].map(Design.boardTheme) == [0,1,0,0] &&
            c.regions.compactMap { if case .theme(let i) = $0.1 {return i};return nil } == [0,1]
        }
        guard let group=model.focus.first(where:{$0.sessions.filter{!$0.pinned}.count>=2}) else {throw URLError(.badURL)}
        do {
            let last=group.sessions.last!
            let wasFolded=c.stacked.remove(group.id) != nil
            let savedScroll=c.scroll
            c.locate(group.id)
            c.needsDisplay=true
            c.displayIfNeeded()
            guard let start=c.regions.last(where:{$0.1 == .row(group.id,last.id)})?.0,
                  let first=group.sessions.firstIndex(where:{!$0.pinned}),
                  let slot=c.layoutCards(c.focus).first(where:{$0.project.id==group.id}) else { throw URLError(.badURL) }
            let frames=c.layoutCards(c.focus).map(\.frame)
            c.pressed = .row(group.id,last.id)
            c.origin = Pt(x:start.minX+85,y:start.minY+12)
            let goal=Pt(x:c.origin.x,y:slot.frame.minY+46+CGFloat(first)*59+12)
            c.dragTo(goal)
            try await check("row drag holds grab point and shifts only crossed chats"){
                c.drag?.shift?.to==first && c.rowMotion.offset(first)>58.9 &&
                c.carry?.frame.minY == goal.y.rounded()-44 && c.layoutCards(c.focus).map(\.frame)==frames
            }
            c.dragTo(Pt(x:c.origin.x+8,y:c.origin.y))
            try await check("reverse drag resets gap"){abs(c.rowMotion.offset(first))<0.01}
            c.dragTo(goal)
            c.finish()
            try await check("landing releases preview"){c.rowMotion.landing==nil && c.carry==nil}
            if wasFolded { c.stacked.insert(group.id) }
            c.scroll=savedScroll
            c.needsDisplay=true
            try await check("session order persisted"){c.project(group.id)?.sessions.first(where:{!$0.pinned})?.id==last.id && second.focus==self.model.focus}
        }
        let library=SessionLibrary(c,nil)
        library.search.stringValue=row.name
        library.local()
        try await check("history search"){library.rows.contains{$0.id==row.id}}
        let target=model.focus.first{$0.id != id && !$0.sessions.contains(where:{$0.id==row.id})}!
        c.activate(.project(id),1)
        try await check("single click on card title keeps search closed"){c.library==nil}
        c.activate(.project(id),2)
        try await check("double click opens search for this card"){c.library?.project?.id==id}
        guard let scoped=c.library else{throw URLError(.badURL)}
        try await check("project history has no separate Hidden filter"){
            !scoped.content.subviews.contains{($0 as? NSButton)?.title=="Hidden"}
        }
        let homeIDs=Set(c.project(id)?.sessions.map(\.id) ?? [])
        try await check("project history excludes board sessions"){
            scoped.panel.sheetParent != nil && scoped.rows.allSatisfy{!homeIDs.contains($0.id)}
        }
        scoped.search.stringValue=row.name
        scoped.local()
        try await check("project search can find a board session"){scoped.rows.contains{$0.id==row.id}}
        if let outside=target.sessions.first(where:{!homeIDs.contains($0.id)}) {
            scoped.search.stringValue=outside.name
            scoped.local()
            try await check("project search excludes other projects"){!scoped.rows.contains{$0.id==outside.id}}
        }
        func click(_ window:NSWindow,_ point:NSPoint) throws {
            guard let event=NSEvent.mouseEvent(with:.leftMouseDown,location:point,modifierFlags:[],
                                                timestamp:ProcessInfo.processInfo.systemUptime,
                                                windowNumber:window.windowNumber,context:nil,
                                                eventNumber:0,clickCount:1,pressure:1) else{throw URLError(.badURL)}
            NSApp.postEvent(event,atStart:false)
        }
        try click(scoped.panel,NSPoint(x:340,y:58))
        try await Task.sleep(for:.milliseconds(100))
        try await check("inside click keeps project search open"){c.library===scoped}
        guard let boardWindow=scoped.panel.sheetParent else{throw URLError(.badURL)}
        try click(boardWindow,NSPoint(x:10,y:10))
        try await check("outside click closes project search"){c.library==nil}
        guard await app.checkMenuSearch(row,target,second) else{print("FAIL menu session search");throw URLError(.badURL)}
        print("PASS menu search, query transfer, add, back, reopen and jump")
        try await check("attach existing session"){c.session(target.id,row.id) != nil && second.focus==self.model.focus}
        var opened:URL?
        var boardOpens=[URL]()
        model.openChat={url in opened=url;boardOpens.append(url);return true}
        let previouslyFolded=c.stacked.remove(id) != nil
        c.locate(id);c.displayIfNeeded()
        guard let rect=c.regions.last(where:{$0.1 == .row(id,row.id)})?.0 else{throw URLError(.badURL)}
        let chatPoint=Pt(x:rect.minX+85,y:rect.minY+15)
        Gesture.send(active,.leftMouseDown,chatPoint)
        try await check("press alone does not launch"){boardOpens.isEmpty && c.pressed == .row(id,row.id)}
        let outside=Pt(x:-15,y:chatPoint.y)
        Gesture.send(active,.leftMouseDragged,outside)
        Gesture.send(active,.leftMouseUp,outside)
        try await check("drag release never opens chat"){boardOpens.isEmpty && c.drag==nil}
        c.displayIfNeeded()
        Gesture.send(active,.leftMouseDown,chatPoint)
        Gesture.send(active,.leftMouseUp,chatPoint)
        try await check("one board click sends exact link"){boardOpens.count==1 && boardOpens.first==row.link}
        Gesture.send(active,.leftMouseDown,chatPoint,2)
        Gesture.send(active,.leftMouseUp,chatPoint,2)
        try await check("double click sends no duplicate"){boardOpens.count==1}
        if previouslyFolded {c.stacked.insert(id)}
        try await check("open exact chat"){opened?.lastPathComponent==row.id && c.session(id,row.id)?.unread==false}
        model.checkFolders()
        try await check("folder availability"){self.model.focus.contains{self.model.availability[$0.id]=="Ready"}}
        let ready=model.focus.first{model.availability[$0.id]=="Ready"}!
        opened=nil
        c.activate(.projectTool(ready.id,"plus.bubble"))
        try await check("isolated new chat"){opened?.lastPathComponent=="11111111-1111-4111-8111-111111111111"}
        let moving=group.sessions.last!
        model.placeChat(ChatPosition(project:group.id,chat:moving.id),in:id,before:nil)
        try await check("move session across projects"){c.session(id,moving.id) != nil && c.session(group.id,moving.id)==nil}
        // Archive-only results are absent from both clients' live snapshots.
        let folder=SessionHistory.directory
        try FileManager.default.createDirectory(at:folder,withIntermediateDirectories:true)
        let recent=UUID().uuidString.lowercased(),older=UUID().uuidString.lowercased(),unknown=UUID().uuidString.lowercased()
        func seed(_ name:String,_ sql:String)throws{
            var db:OpaquePointer?
            defer{sqlite3_close(db)}
            guard sqlite3_open(folder.appendingPathComponent(name).path,&db)==SQLITE_OK,
                  sqlite3_exec(db,sql,nil,nil,nil)==SQLITE_OK else{throw URLError(.cannotCreateFile)}
        }
        try seed("thread_history_1.sqlite","""
          CREATE TABLE IF NOT EXISTS thread_items(thread_id,item_type,rollout_ordinal,created_at_ms,completed_at_ms,item_json);
          INSERT INTO thread_items VALUES ('\(older)','userMessage',1,1797156100000,NULL,'{"content":[{"text":"Scoped search fixture"}]}'),
          ('\(recent)','agentMessage',2,1797156200000,1797157200000,'{"text":"Scoped search fixture"}'),
          ('\(older)','commandExecution',3,1797157900000,NULL,'{"text":"Tool fixture"}');
          """)
        try await check("message search reads only requested sessions and chat messages"){
            SessionHistory.matchingMessages("scoped search",[older])==[older:"Scoped search fixture"] &&
            SessionHistory.matchingMessages("tool fixture",[older]).isEmpty
        }
        guard let root=model.snapshot?.workstreams.projectRoots?[target.id] else{throw URLError(.badURL)}
        let quotedRoot=root.replacingOccurrences(of:"'",with:"''")
        try seed("state_5.sqlite","""
          CREATE TABLE IF NOT EXISTS threads(id,name,title,preview,cwd,project_id);
          INSERT INTO threads VALUES ('\(recent)','Reading list','','Summary','\(quotedRoot)',NULL);
          """)
        c.browse()
        guard let history=c.library else{throw URLError(.badURL)}
        history.modes.selectItem(at:2);history.modeChanged()
        history.set([.init(id:unknown,title:"Unknown date",context:"No message timestamp"),
                     .init(id:older,title:"Review notes",context:"Notes from the earlier discussion"),
                     .init(id:recent,title:String(repeating:"Reading list · 文献推荐 ",count:6),context:"Shortlist of papers for the reading group")])
        try await check("last message descending, ignore tools, unknown last"){
            history.rows.map(\.id)==[recent,older,unknown] && history.rows.first?.ms==1797157200000
        }
        try? await Task.sleep(for:.milliseconds(300))
        if let view=history.panel.contentView,let rep=view.bitmapImageRepForCachingDisplay(in:view.bounds){
            view.cacheDisplay(in:view.bounds,to:rep)
            try rep.representation(using:.png,properties:[:])?.write(to:Bundle.main.bundleURL.appendingPathComponent("history.png"))
        }
        history.table.selectRowIndexes([2],byExtendingSelection:false)
        try await check("unknown source requires choosing a project"){history.restore.isHidden && history.add.isEnabled}
        history.table.selectRowIndexes([0],byExtendingSelection:false)
        try await check("archive origin matches project root"){!history.restore.isHidden && history.restore.title=="Add to "+target.name}
        history.restore.performClick(nil)
        try await check("global search attach and sync archived session"){
            c.library==nil && c.session(target.id,recent)?.name=="Reading list" && second.focus==self.model.focus
        }
        let fresh=Model(api:model.api);fresh.refresh()
        try await check("linked session survives reload"){fresh.focus==self.model.focus}
        let picker=SessionLibrary(c,nil)
        picker.set([.init(id:recent,title:"Reading list",context:"")])
        picker.menuNeedsUpdate(picker.add.menu!)
        try await check("already added disabled"){
            picker.add.menu?.items.first(where:{$0.representedObject as? String==target.id})?.isEnabled==false
        }
        try await check("already in original project"){!picker.restore.isHidden && !picker.restore.isEnabled}
        model.apply(.hide(recent,true))
        try await check("hide historical session"){c.session(target.id,recent)==nil}
        let menuLibrary=SessionLibrary(model:model)
        menuLibrary.set([.init(id:recent,title:"Reading list",context:"")])
        try await check("menu identifies hidden session"){menuLibrary.restore.title=="Add to "+target.name && menuLibrary.restore.isEnabled}
        menuLibrary.restore.performClick(nil)
        try await check("menu restores without duplicate"){c.project(target.id)?.sessions.filter{$0.id==recent}.count==1 && second.focus==self.model.focus}
        let primary=self.model.focus
        let frame=window?.frame
        weak var oldWindow=window
        window?.close()
        try await check("window size retained"){(oldWindow as? WorkspaceWindow)?.originalFrame==frame}
        try await check("native window released"){self.canvas==nil && self.window==nil}
        guard await app.checkMenuOnly("Reading list",recent) else{print("FAIL menu only history");throw URLError(.badURL)}
        print("PASS menu history without board, archived date and Escape")
        show()
        try await check("reopen synced"){self.canvas != nil && self.window?.frame==frame && self.model.focus==primary}
    }
}
#endif
