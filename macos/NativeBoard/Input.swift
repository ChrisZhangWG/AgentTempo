import AppKit
extension BoardCanvas {
    func project(_ id:String)->Project?{model.projects.first{$0.id==id}}
    func session(_ p:String,_ id:String)->Session?{project(p)?.sessions.first{$0.id==id}}
    func hidden(_ p:Project)->[Session] {
        guard let snap=model.snapshot,let idx=model.index else{return []}
        return (snap.overview.selectedThreads?[p.id] ?? []).compactMap { id in
            guard snap.attention.archivedThreads?[id]==true,let t=idx.rows[id] else{return nil}
            return Session(id:id,name:t.name ?? "Untitled",host:t.hostId,state:t.state ?? "stale",completed:t.latestTaskCompletedAt ?? 0,task:t.currentTask ?? "",pinned:false,unreadSince:nil)
        }
    }
    func toast(_ message:String,back:(()->Void)?=nil){
        notice=message;undo=back;toastID+=1;let id=toastID;needsDisplay=true
        DispatchQueue.main.asyncAfter(deadline:.now()+4){[weak self] in
            guard let self,self.toastID==id else{return}
            self.notice="";self.undo=nil;self.needsDisplay=true
        }
    }
    func toggleFind(_ show:Bool){
        searching=show;query="";selection=0;searchScroll=0;search.stringValue="";search.isHidden = !show
        if show{detail=nil;search.frame=Rect(x:(bounds.width-452)/2,y:87,width:452,height:25)}
        window?.makeFirstResponder(show ? search:self);needsDisplay=true
    }
    func controlTextDidChange(_ obj:Notification){query=search.stringValue;selection=0;searchScroll=0;needsDisplay=true}
    func control(_ control:NSControl,textView:NSTextView,doCommandBy selector:Selector)->Bool{
        switch selector{
        case #selector(insertNewline(_:)):if matches.indices.contains(selection){locate(matches[selection].id)}
        case #selector(cancelOperation(_:)):toggleFind(false)
        case #selector(moveUp(_:)):selectResult(-1)
        case #selector(moveDown(_:)):selectResult(1)
        default:return false
        }
        return true
    }
    func selectResult(_ delta:Int){
        selection=min(max(0,matches.count-1),max(0,selection+delta))
        searchScroll=max(0,min(selection,max(searchScroll,selection-7)));needsDisplay=true
    }
    func locate(_ id:String){
        toggleFind(false)
        deck=project(id)?.deck ?? false
        if deck{deckScroll=CGFloat(deckItems.firstIndex{$0.id==id} ?? 0)*47}
        else{scroll=0;scroll=max(0,(layoutCards(focus).first{$0.project.id==id}?.frame.minY ?? 70)-70)}
        highlight=id;highlightID+=1;let token=highlightID
        DispatchQueue.main.asyncAfter(deadline:.now()+1.5){[weak self] in
            if self?.highlightID==token{self?.highlight=nil;self?.needsDisplay=true}
        }
    }
    func showProject(_ id:String){detail=id;hiddenOnly=false;detailScroll=0;peek=nil;needsDisplay=true}
    func setTheme(_ value:Int){
        theme=value;window?.appearance=NSAppearance(named:theme==1 ? .darkAqua:.aqua)
        if !Runtime.isolated{defaults.set(theme,forKey:"palette")}
        needsDisplay=true
    }
    func move(_ e:NSEvent){
        let pt=convert(e.locationInWindow,from:nil)
        guard drag==nil else{return}
        let prior=pointer;pointer=pt
        if !searching && detail==nil {
            let expanded=slots.first{ s in s.project.id==peek && Rect(origin:s.frame.origin,size:NSSize(width:s.frame.width,height:height(s.project,expanded:true))).contains(pt) }
            let next=expanded?.project.id ?? slots.first{$0.frame.contains(pt) && stacked.contains($0.project.id)}?.project.id
            if next != peek {peek=next;needsDisplay=true}
        }
        if prior.y<53 || pt.y<53 || deck || searching || detail != nil || slots.contains(where:{$0.frame.contains(prior) || $0.frame.contains(pt)}){needsDisplay=true}
    }
    func down(_ e:NSEvent){
        origin=convert(e.locationInWindow,from:nil);pointer=origin;pressed=at(origin)
        if pressed == .bar {if e.clickCount==2 {window?.performZoom(nil)} else {window?.performDrag(with:e)};pressed = .idle;return}
        if !searching {window?.makeFirstResponder(self)}
        needsDisplay=true
    }
    func cancel(){
        if drag != nil{lower();slide.removeAll();transition?.invalidate()}
        else if searching{toggleFind(false)}
        else if detail != nil{detail=nil}
        else if deck{deck=false}
        else{keyboard=nil;notice=""}
        pressed = .idle;needsDisplay=true
    }
    func glide(){
        guard !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion else{return}
        slide=Dictionary(uniqueKeysWithValues:slots.map{($0.project.id,$0.frame)})
        since=ProcessInfo.processInfo.systemUptime
        transition?.invalidate()
        let clock=Timer(timeInterval:1/60,repeats:true){[weak self] t in
            MainActor.assumeIsolated {
                guard let self else{t.invalidate();return}
                self.needsDisplay=true
                if ProcessInfo.processInfo.systemUptime-self.since>=0.14{t.invalidate();self.slide.removeAll()}
            }
        }
        transition=clock;RunLoop.main.add(clock,forMode:.common)
    }
    func dragged(_ e:NSEvent){dragTo(convert(e.locationInWindow,from:nil))}
    func dragTo(_ pt:Pt){
        guard detail==nil && !searching && hypot(pt.x-origin.x,pt.y-origin.y)>4 else{return}
        if drag==nil {
            var id:String,s:Session?
            switch pressed{
            case let .project(key):id=key
            case let .row(key,sid):id=key;s=session(key,sid)
            default:return
            }
            let start=regions.last{$0.1==pressed}?.0 ?? .zero
            if project(id)?.deck==true{deck=false}
            base=layoutCards(focus)
            peek=nil
            drag=DragItem(id:id,start:origin,source:start,point:pt,session:s)
        }
        guard var d=drag else{return}
        d.point=pt;d.index=nil;d.column=nil;d.destination=nil;d.before=nil
        d.onDeck=d.session==nil && project(d.id)?.deck==false && bounds.contains(pt) && pt.y>52 && pt.x>=area-54
        if pt.y>52 && pt.x<area && bounds.contains(pt) && !d.onDeck{
            if let s=d.session{
                if let slot=base.first(where:{$0.frame.contains(pt)}){
                    let rows=slot.project.sessions
                    let i=max(0,Int((pt.y-slot.frame.minY-16)/59))
                    if slot.project.id != d.id || !rows.indices.contains(i) || rows[i].id != s.id {
                        d.destination=slot.project.id;d.before=rows.indices.contains(i) ? rows[i].id:nil
                    }
                }
            }else{
                let col=min(columns-1,max(0,Int((pt.x-15)/((area-30)/CGFloat(columns)))))
                let others=base.filter{$0.project.id != d.id}
                let lane=others.filter{$0.col==col}
                if let next=lane.first(where:{pt.y<$0.frame.midY}){d.index=others.firstIndex{$0.project.id==next.project.id}}
                else if let last=lane.last,let i=others.firstIndex(where:{$0.project.id==last.project.id}){d.index=i+1}
                else{d.index=min(others.count,col)}
                d.column=col
            }
        }
        let shifted = d.index != drag?.index || d.column != drag?.column
        if shifted{glide()}
        if shifted || carry==nil || d.destination != drag?.destination || d.before != drag?.before || d.onDeck != drag?.onDeck {needsDisplay=true}
        drag=d
        lift(d)
    }
    func finish(){
        guard let d=drag else{return}
        defer{lower();pressed = .idle;needsDisplay=true}
        if let s=d.session,let dest=d.destination{
            guard session(d.id,s.id) != nil else{return}
            if dest==d.id {model.apply(.linkRow(dest,s.id,d.before))}
            else {
                Task {
                    do {
                        try await model.api.change(.moveRow(s.id,d.id,dest))
                        if d.before != nil {try await model.api.change(.linkRow(dest,s.id,d.before))}
                        model.refresh()
                    } catch {toast("Could not move session")}
                }
            }
            return
        }
        if d.onDeck {store(d.id);return}
        if let i=d.index,let col=d.column {
            for slot in base{manual[slot.project.id]=slot.col}
            manual[d.id]=col
            if !Runtime.isolated{defaults.set(manual,forKey:"lanes")}
            model.place(d.id,at:i)
        }
    }
    func store(_ id:String){
        let old=focus.firstIndex{$0.id==id} ?? 0
        if model.moveProject(id,toDeck:true){toast("Moved to On Deck"){[weak self] in
            guard let self else{return};self.model.place(id,at:min(old,self.model.focus.count))
        }}
    }
    func wheel(_ e:NSEvent){
        let delta=e.scrollingDeltaY*(e.hasPreciseScrollingDeltas ? 1:14)
        if searching{selectResult(delta<0 ? 1:-1)}
        else if detail != nil{detailScroll=min(detailMax,max(0,detailScroll-delta))}
        else if deck && convert(e.locationInWindow,from:nil).x>area {deckScroll=min(maxDeck,max(0,deckScroll-delta))}
        else{scroll=min(maxScroll,max(0,scroll-delta));peek=nil}
        needsDisplay=true
    }
    func up(_ e:NSEvent){
        pointer=convert(e.locationInWindow,from:nil)
        if drag != nil {
            if hypot(pointer.x-origin.x,pointer.y-origin.y)<5 {cancel();return}
            dragTo(pointer);finish();return
        }
        defer{pressed = .idle;needsDisplay=true}
        guard pressed == at(pointer) else{return}
        activate(pressed,e.clickCount)
    }
    func activate(_ target:Target,_ clicks:Int=1){
        defer{needsDisplay=true}
        switch target{
        case .find:toggleFind(true)
        case .projects,.rail:deck.toggle();deckScroll=0
        case .dismiss:cancel()
        case .clearNotice:notice="";undo=nil
        case .undo:let work=undo;notice="";undo=nil;work?()
        case .refresh:model.refresh();model.checkFolders()
        case .alerts:chooseAlerts()
        case .reader:openReader?()
        case .tools:Runtime.tools()
        case .theme(let i):setTheme(i)
        case .result(let id):locate(id)
        case .restore(let id):model.place(id,at:focus.count);deck=false
        case .project(let id):showProject(id)
        case .projectTool(let id,let tool):
            switch tool{
            case "browse":browse(project(id))
            case "tray":store(id)
            case "rectangle.stack":
                if stacked.contains(id){stacked.remove(id)}else{stacked.insert(id)}
                if !Runtime.isolated{defaults.set(Array(stacked),forKey:"stacks")};peek=nil
            case "plus.bubble":
                if model.availability[id]=="Ready" {model.newChat(id)}
                else {toast("New Chat unavailable for this project")}
            case "hidden":hiddenOnly.toggle();detailScroll=0
            default:showProject(id)
            }
        case let .row(p,id):keyboard=(p,id);if clicks==2{open(p,id)}
        case let .status(p,id):
            if clicks==1,let s=session(p,id){model.apply(.read(id,s.completed,unread:!s.unread))}
        case let .action(p,id,action):
            switch action{
            case "restore":model.apply(.hide(id,false))
            case "eye.slash":model.apply(.hide(id,true));toast("Hidden from board"){[weak self] in self?.model.apply(.hide(id,false))}
            case "pin":if let s=session(p,id){model.apply(.pin(p,id,!s.pinned))}
            case "copy":
                if let link=session(p,id)?.link{NSPasteboard.general.clearContents();NSPasteboard.general.setString(link.absoluteString,forType:.string);toast("Session link copied")}
            case "ellipsis":menu(p,id)
            default:open(p,id)
            }
        default:break
        }
    }
    func open(_ p:String,_ id:String){
        if let s=session(p,id){model.open(s)}
    }
    func context(_ e:NSEvent){
        pointer=convert(e.locationInWindow,from:nil)
        switch at(pointer){
        case let .row(p,id),let .status(p,id),let .action(p,id,_):menu(p,id)
        default:break
        }
    }
    func menu(_ p:String,_ id:String){
        guard let s=session(p,id) else{return}
        let menu=NSMenu()
        for (name,a) in [(s.pinned ? "Unpin":"Pin","pin"),(s.unread ? "Mark as read":"Mark as unread","status"),("Copy session link","copy"),("Open in Codex","open"),("Hide from board","eye.slash")] {
            let cell=menu.addItem(withTitle:name,action:#selector(chosen(_:)),keyEquivalent:"")
            cell.target=self;cell.representedObject=[p,id,a]
        }
        menu.popUp(positioning:nil,at:pointer,in:self)
    }
    @objc func chosen(_ item:NSMenuItem){
        guard let a=item.representedObject as? [String] else{return}
        activate(a[2]=="status" ? .status(a[0],a[1]):.action(a[0],a[1],a[2]))
    }
    func key(_ e:NSEvent)->Bool {
        if e.keyCode==53{cancel();return true}
        let rows=focus.flatMap{p in p.sessions.map{(p.id,$0.id)}}
        if [125,126].contains(e.keyCode),!rows.isEmpty {
            let i=rows.firstIndex{$0.0==keyboard?.0 && $0.1==keyboard?.1} ?? -1
            keyboard=rows[max(0,min(rows.count-1,i+(e.keyCode==125 ? 1:-1)))];needsDisplay=true;return true
        }
        guard let (p,id)=keyboard else{return false}
        if e.keyCode==36{open(p,id);return true}
        if e.charactersIgnoringModifiers=="e" && !e.modifierFlags.contains(.command){activate(.action(p,id,"eye.slash"));return true}
        return false
    }
}
