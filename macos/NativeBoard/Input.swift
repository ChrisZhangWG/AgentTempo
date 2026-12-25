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
        projectsOnly=false;searching=show;activityFilter=nil;query="";selection=0;searchScroll=0;search.stringValue="";search.isHidden = !show
        if show{detail=nil;peek=nil;search.frame=Rect(x:(bounds.width-finderWidth)/2+16,y:78,width:finderWidth-32,height:26)}
        window?.makeFirstResponder(show ? search:self);needsDisplay=true
    }
    func controlTextDidChange(_ obj:Notification){query=search.stringValue;selection=0;searchScroll=0;needsDisplay=true}
    func control(_ control:NSControl,textView:NSTextView,doCommandBy selector:Selector)->Bool{
        switch selector{
        case #selector(insertNewline(_:)):
            let list=matches
            if list.indices.contains(selection){let item=list[selection];activate(.result(item.id,item.chat?.id),2)}
        case #selector(cancelOperation(_:)):toggleFind(false)
        case #selector(moveUp(_:)):selectResult(-1)
        case #selector(moveDown(_:)):selectResult(1)
        default:return false
        }
        return true
    }
    func selectResult(_ delta:Int){
        selection=min(max(0,matches.count-1),max(0,selection+delta))
        searchScroll=max(0,min(selection,max(searchScroll,selection-finderCapacity+1)));needsDisplay=true
    }
    func showSearchProject(_ id:String){
        guard let item=project(id) else{return}
        let restoring=item.deck && !focus.contains(where:{$0.id==id})
        if restoring {
            guard model.pendingFocus==nil else {toast("Finishing the previous move. Try again.");return}
            model.place(id,at:focus.count)
        }
        locate(id)
        if restoring {presentFromDot(id)}
    }
    func locate(_ id:String){
        toggleFind(false)
        deck=project(id)?.deck==true && !focus.contains{$0.id==id}
        if deck, let item = project(id) {
            foldedDevices.remove(item.device.id)
            deckScroll = CGFloat(max(0,(deckRows.firstIndex { $0.project?.id == id } ?? 0)-1))*47
        }
        else{scroll=0;scroll=max(0,(layoutCards(focus).first{$0.project.id==id}?.frame.minY ?? 70)-70)}
        highlight=id;highlightID+=1;let token=highlightID
        DispatchQueue.main.asyncAfter(deadline:.now()+1.5){[weak self] in
            if self?.highlightID==token{self?.highlight=nil;self?.needsDisplay=true}
        }
    }
    func showProject(_ id:String){detail=id;hiddenOnly=false;detailScroll=0;peek=nil;needsDisplay=true}
    func setTheme(_ value:Int){
        theme=Design.boardTheme(value);window?.appearance=NSAppearance(named:theme==1 ? .darkAqua:.aqua)
        if !Runtime.isolated{defaults.set(theme,forKey:"palette")}
        needsDisplay=true
    }
    func move(_ e:NSEvent){
        let pt=convert(e.locationInWindow,from:nil)
        guard drag==nil else{return}
        let prior=pointer;pointer=pt
        if at(prior) != at(pt) || windowsFrame.contains(prior) != windowsFrame.contains(pt) {
            if windowsFrame.contains(pt), at(pt) == .bar { toolTip = "Windows · " + windowsStatus.rawValue }
            else if case let .project(id) = at(pt) { toolTip = project(id)?.device.hint }
            else { toolTip = nil }
        }
        if !searching && detail==nil {
            let expanded=slots.first{ s in s.project.id==peek && Rect(origin:s.frame.origin,size:NSSize(width:s.frame.width,height:height(s.project,expanded:true))).contains(pt) }
            let next=expanded?.project.id ?? slots.first{$0.frame.contains(pt) && isFolded($0.project.id)}?.project.id
            if next != peek {peek=next;needsDisplay=true}
        }
        // Hover styles depend on hit regions, not the exact pixel within them.
        if at(prior) != at(pt) || dotRegion.contains(pt) != dotRegion.contains(prior)
            || slots.contains(where:{$0.frame.contains(prior) != $0.frame.contains(pt)}) {
            if !searching && detail==nil && !deck && peek==nil && !needsDisplay &&
                bounds.contains(prior) && bounds.contains(pt) && prior.y>62 && pt.y>62 &&
                prior.x<area && pt.x<area && !dotRegion.contains(prior) && !dotRegion.contains(pt) {
                for slot in slots where slot.frame.contains(prior) || slot.frame.contains(pt) {
                    setNeedsDisplay(slot.frame.insetBy(dx:-12,dy:-12))
                }
            } else {needsDisplay=true}
        }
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
        guard detail==nil && hypot(pt.x-origin.x,pt.y-origin.y)>4 else{return}
        if drag==nil {
            var id:String,s:Session?
            let fromSearch=searching
            switch pressed{
            case let .result(key,nil) where fromSearch:
                guard project(key) != nil,model.pendingFocus==nil else{return}
                id=key
                toggleFind(false)
                deck=false
            case let .project(key):id=key
            case let .row(key,sid):id=key;s=session(key,sid)
            default:return
            }
            let start=regions.last{$0.1==pressed}?.0 ?? .zero
            if project(id)?.deck==true{deck=false}
            base=layoutCards(focus)
            peek=nil
            drag=DragItem(id:id,start:origin,source:start,point:pt,fromSearch:fromSearch,session:s)
        }
        guard var d=drag else{return}
        d.shift=nil
        d.point=pt;d.index=nil;d.column=nil;d.destination=nil;d.before=nil
        let canStore = !d.fromSearch && d.session==nil && project(d.id)?.deck==false && bounds.contains(pt)
        // Measure against the stationary hit area, never against the expanding highlight.
        let target=dotDrop
        d.onDeck=canStore && target.contains(pt)
        let dx=max(0,abs(pt.x-target.midX)-target.width/2)
        let dy=max(0,abs(pt.y-target.midY)-target.height/2)
        let t=canStore ? max(0,1-hypot(dx,dy)/135):0
        let reduced=NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        d.proximity=reduced ? (d.onDeck ? 1:0):t*t*(3-2*t)
        if d.proximity != drag?.proximity || (!reduced && d.session==nil && !d.fromSearch &&
            drag.map({drawerFrame(at:$0.point,reduceMotion:false)}) != drawerFrame(at:pt,reduceMotion:false)) {
            setNeedsDisplay(target.insetBy(dx:-20,dy:-24))
        }
        if pt.y>52 && pt.x<area && bounds.contains(pt) && !d.onDeck{
            if let s=d.session{
                if let slot=base.first(where:{$0.frame.contains(pt)}){
                    let rows=slot.project.sessions
                    let i=max(0,Int((pt.y-slot.frame.minY-16)/59))
                    if slot.project.id == d.id {
                        let proposed = Int(((pt.y - (d.start.y-d.source.minY) - slot.frame.minY - 46)/59).rounded())
                        if !isFolded(d.id), let shift = ChatShift(rows,moving:s.id,proposed:proposed) {
                            d.shift = shift
                            d.destination = d.id
                            d.before = shift.before(rows)
                        }
                    } else {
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
        if d.session != nil, d.shift != drag?.shift {
            rowMotion.show(d.shift,count:project(d.id)?.sessions.count ?? 0,canvas:self)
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
            if let shift = d.shift {
                landRow(d,session:s,shift:shift)
                if shift.from == shift.to { return }
            }
            model.placeChat(ChatPosition(project:d.id,chat:s.id),in:dest,before:d.before) { [weak self] in
                self?.toast("Could not move session")
            }
            return
        }
        if d.onDeck {store(d.id);return}
        if let i=d.index,let col=d.column {
            guard model.pendingFocus==nil,project(d.id) != nil else{return}
            for slot in base{manual[slot.project.id]=slot.col}
            manual[d.id]=col
            if !Runtime.isolated{defaults.set(manual,forKey:"lanes")}
            let restoring=d.fromSearch && project(d.id)?.deck==true
            model.place(d.id,at:i)
            if restoring {presentFromDot(d.id)}
        }
    }
    func store(_ id:String){
        let old=focus.firstIndex{$0.id==id} ?? 0
        guard let item=project(id),model.moveProject(id,toDeck:true) else{return}
        // Keep every remaining card in its existing column.
        for slot in (drag == nil ? slots:base) {manual[slot.project.id]=slot.col}
        if !Runtime.isolated {defaults.set(manual,forKey:"lanes")}
        if drag?.id==id,let preview=carry {
            preview.stopDocking()
            carry=nil
            fly(preview,id:id,restoring:false)
        } else if let slot=slots.first(where:{$0.project.id==id}) {
            fly(dotCard(item,slot.frame),id:id,restoring:false)
        }
        toast("Moved to On Deck"){[weak self] in
            guard let self else{return}
            self.model.place(id,at:min(old,self.model.focus.count))
            self.presentFromDot(id)
        }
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
        case .find,.projects:
            if !searching {toggleFind(true)}
            projectsOnly=target == .projects
            activityFilter=nil;selection=0;searchScroll=0
            window?.makeFirstResponder(search)
        case .dot:
            guard !Runtime.isolated,clicks==1 else{return}
            if !NSWorkspace.shared.open(URL(string:"codex://dots")!) {toast("Couldn’t open Dot")}
        case .sessions:browse()
        case .rail:deck.toggle();deckScroll=0
        case .cabinet(let host): foldedDevices.formSymmetricDifference([host])
        case .dismiss:cancel()
        case .clearNotice:notice="";undo=nil
        case .undo:let work=undo;notice="";undo=nil;work?()
        case .refresh:model.manualRefresh();model.checkFolders()
        case .boardTab:if searching {cancel()}
        case .reader:openReader?(.read)
        case .writer:openReader?(.write)
        case .theme(let i):setTheme(i)
        case .locateActivity(let kind):locateActivity(kind)
        case .activity(let kind):
            let find=searching ? filter:QuickFind("")
            toggleFind(true)
            activityFilter=find.activity==kind ? nil:kind
            query=find.terms.joined(separator:" ")
            search.stringValue=query
            search.currentEditor()?.selectedRange=NSRange(location:(query as NSString).length,length:0)
        case .result(let id,let chat):
            if let chat {
                let historical=id.isEmpty ? matches.first{$0.id.isEmpty && $0.chat?.id==chat}?.chat:nil
                toggleFind(false)
                if let historical {model.open(historical)} else {open(id,chat)}
            } else if clicks>=2 {
                showSearchProject(id)
            } else if let i=matches.firstIndex(where:{$0.id==id && $0.chat==nil}) {
                selection=i
            }
        case .restore(let id):
            if searching {showSearchProject(id)}
            else {model.place(id,at:focus.count);deck=false}
        case .project(let id):
            if let project=project(id), project.deck || clicks==2 {detail=nil;peek=nil;browse(project)}
        case .projectTool(let id,let tool):
            switch tool{
            case "browse":browse(project(id))
            case "tray":store(id)
            case "rectangle.stack":
                if isFolded(id){stacked.remove(id)}else{stacked.insert(id)};revealed.remove(id)
                if !Runtime.isolated{defaults.set(Array(stacked),forKey:"stacks")};peek=nil
            case "plus.bubble":
                let status=model.chatStatus(id)
                if status=="Ready" {model.newChat(id)}
                else {model.checkFolders();toast(status)}
            case "hidden":hiddenOnly.toggle();detailScroll=0
            default:showProject(id)
            }
        case let .row(p,id):
            keyboard=(p,id)
            // Mouse-up has already ruled out a drag. Ignore follow-up clicks on the board.
            if clicks == (detail == nil ? 1 : 2) {open(p,id)}
        case let .status(p,id):
            if clicks==1,let s=session(p,id){model.apply(.read(id,s.completed,unread:!s.unread))}
        case let .action(p,id,action):
            switch action{
            case "restore":model.apply(.hide(id,false))
            case "eye.slash":model.apply(.hide(id,true));toast("Hidden from board"){[weak self] in self?.model.apply(.hide(id,false))}
            case "pin":if let s=session(p,id){model.apply(.pin(p,id,!s.pinned))}
            case "copyID":
                SessionRow.copyID(id,to:.general);toast("Chat ID copied")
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
        for (name,a) in [(s.pinned ? "Unpin":"Pin","pin"),(s.unread ? "Mark as read":"Mark as unread","status"),("Copy ID","copyID"),("Copy session link","copy"),(s.openLabel,"open"),("Hide from board","eye.slash")] {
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
        guard !searching,detail==nil,drag==nil else{return false}
        let rows=focus.flatMap { p -> [(String,String)] in
            if isFolded(p.id),peek != p.id,let top=p.stackTop { return [(p.id,top.id)] }
            return p.sessions.map{(p.id,$0.id)}
        }
        if [125,126].contains(e.keyCode),!rows.isEmpty {
            let i=rows.firstIndex{$0.0==keyboard?.0 && $0.1==keyboard?.1} ?? -1
            let target=rows[i<0 ? (e.keyCode==125 ? 0:rows.count-1):max(0,min(rows.count-1,i+(e.keyCode==125 ? 1:-1)))]
            keyboard=target
            if let slot=slots.first(where:{$0.project.id==target.0}) {
                let index=isFolded(target.0) && peek != target.0 ? 0:slot.project.sessions.firstIndex{$0.id==target.1} ?? 0
                let y=slot.frame.minY+46+CGFloat(index)*Design.row
                if y<58 {scroll=max(0,scroll+y-58)}
                else if y+Design.row>bounds.height-8 {scroll=min(maxScroll,scroll+y+Design.row+8-bounds.height)}
            }
            needsDisplay=true;return true
        }
        guard let (p,id)=keyboard,rows.contains(where:{$0.0==p && $0.1==id}) else{return false}
        if e.modifierFlags.contains(.command),e.charactersIgnoringModifiers?.lowercased()=="c" {
            activate(.action(p,id,e.modifierFlags.contains(.shift) ? "copy":"copyID"));return true
        }
        if e.keyCode==36{open(p,id);return true}
        if e.charactersIgnoringModifiers=="e" && !e.modifierFlags.contains(.command){activate(.action(p,id,"eye.slash"));return true}
        return false
    }
}
