import AppKit
extension BoardCanvas {
    func foldSymbol(_ id:String)->String {isFolded(id) ? "chevron.right":"chevron.down"}
    var columnWidth:CGFloat { floor((area-44-Design.gap*CGFloat(columns-1))/CGFloat(columns)) }
    func height(_ p:Project,expanded:Bool=false,folded:Bool=false)->CGFloat {
        let count=(folded || isFolded(p.id)) && !expanded && p.sessions.count>1 ? 1:p.sessions.count
        return 51+CGFloat(max(count,1))*Design.row+(count<p.sessions.count ? 14:0)
    }
    func layoutCards(_ projects:[Project])->[Slot] {
        let width=columnWidth
        var bottoms=[CGFloat](repeating:70,count:columns)
        var result=[Slot]()
        for p in projects {
            let suggested=bottoms.firstIndex(of:bottoms.min()!)!
            let preferred=(drag?.id==p.id && drag?.session==nil ? drag?.column:nil) ?? (drag == nil ? nil : base.first(where:{$0.project.id==p.id})?.col) ?? manual[p.id] ?? suggested
            let col=preferred<columns ? preferred:suggested
            let rect=Rect(x:22+CGFloat(col)*(width+Design.gap),y:bottoms[col]-scroll,width:width,height:height(p))
            bottoms[col]+=ceil((rect.height+14)/2)*2
            result.append(Slot(project:p,frame:rect,col:col))
        }
        maxScroll=max(0,(bottoms.max() ?? 0)-bounds.height+14)
        if !deck {
            for s in result where s.frame.minX<bounds.midX+22 && s.frame.maxX>bounds.midX-22 {
                maxScroll=max(maxScroll,s.frame.maxY+scroll+59-bounds.height)
            }
        }
        return result
    }
    func card(_ item:Slot,floating:Bool=false,folded:Bool=false){
        let p=item.project,r=item.frame,x=r.minX,y=r.minY,w=r.width
        let over=r.contains(pointer) && drag==nil && detail==nil && !searching
        let receiving=drag?.destination==p.id && drag?.id != p.id
        NSGraphicsContext.saveGraphicsState()
        if floating || over {
            let shadow=NSShadow();shadow.shadowColor=NSColor.black.withAlphaComponent(floating ? 0.35:0.16);shadow.shadowBlurRadius=floating ? 15:7;shadow.shadowOffset=NSSize(width:0,height:-3);shadow.set()
        }
        let tinted = p.device.remote && !p.device.offline
        let surface = tinted ? panel.blended(withFraction: 0.07, of: blue) ?? panel : panel
        box(r,surface,Design.radius,receiving || highlight==p.id ? blue:over ? selected:line)
        NSGraphicsContext.restoreGraphicsState()
        NSGraphicsContext.saveGraphicsState()
        NSBezierPath(roundedRect:r,xRadius:Design.radius,yRadius:Design.radius).addClip()
        box(Rect(x:x,y:y,width:w,height:38),tinted ? hover.blended(withFraction: 0.12, of: blue) ?? hover : panel)
        hit(Rect(x:x,y:y,width:w,height:38),.project(p.id))
        badge(p,x+12,y+7)
        var unread=0,running=0,waiting=0
        for session in p.sessions {
            switch session.state {
            case "waiting":waiting+=1
            case "running":running+=1
            case "unread":unread+=1
            default:break
            }
        }
        let count=p.sessions.count
        let summary=p.device.offline ? "Offline" : waiting>0 ? "\(waiting) needs you":unread>0 ? "\(unread) unread":running>0 ? "\(running) running":"\(count) session"+(count==1 ? "":"s")
        let c=waiting>0 ? orange:unread>0 ? green:running>0 ? blue:muted
        text(p.name,x+43,y+19,w-(over ? 158:136),16,ink,true)
        if over {
            for (i,sym) in ["arrow.up.right.square","tray","rectangle.stack","plus.bubble"].enumerated(){
                let symbol=sym=="rectangle.stack" ? foldSymbol(p.id):sym
                control(Rect(x:r.maxX-31-CGFloat(i)*25,y:y+7,width:24,height:24),.projectTool(p.id,sym),symbol)
            }
        }else if unread+running+waiting>0 {
            box(Rect(x:r.maxX-99,y:y+8,width:87,height:22),c.withAlphaComponent(0.10),8)
            text(summary,r.maxX-98,y+19,85,11.5,c,true,.center)
        }else{text(summary,r.maxX-95,y+19,85,11.5,c,false,.right)}
        var rows=p.sessions
        if (folded || (isFolded(p.id) && peek != p.id)) && count>1, let top=p.stackTop {
            rows=[top]
            for i in [2,1]{let inset=CGFloat(i)*7;box(Rect(x:x+6+inset,y:y+46+inset,width:w-12-inset*2,height:58),panel,9,line)}
        }
        if rows.isEmpty{text("No sessions",x+18,y+73,w-36,12,muted)}
        for (i,s) in rows.enumerated(){
            let source = drag?.id == p.id && drag?.session != nil
            if source && drag?.session?.id == s.id { continue }
            if rowMotion.landing == ChatPosition(project:p.id,chat:s.id) { continue }
            let dy = source ? rowMotion.offset(i) : 0
            let rect=Rect(x:x+6,y:y+46+CGFloat(i)*59+dy,width:w-12,height:58)
            if !floating && !rect.intersects(visibleRect){continue}
            if rows.count<count {box(rect,panel,9,line)}
            row(p,s,rect)
            if receiving && drag?.before==s.id{box(Rect(x:x+12,y:rect.minY-1,width:w-24,height:2),blue,1)}
        }
        if receiving && drag?.before==nil{box(Rect(x:x+12,y:r.maxY-5,width:w-24,height:2),blue,1)}
        NSGraphicsContext.restoreGraphicsState()
    }
    func paint(_ dirty:Rect){
        bg.setFill();dirty.fill()
        regions.removeAll(keepingCapacity:true)
        var projects=focus
        if let d=drag,d.session==nil,let p=model.projects.first(where:{$0.id==d.id}) {
            projects.removeAll{$0.id==p.id}
            if let i=d.index,!d.onDeck {projects.insert(p,at:min(i,projects.count))}
        }
        slots=layoutCards(projects)
        if scroll>maxScroll && drag==nil {scroll=maxScroll;slots=layoutCards(projects)}
        let t=min(1,(ProcessInfo.processInfo.systemUptime-since)/0.14)
        var last:Slot?
        for var s in slots {
            if t<1,let old=slide[s.project.id] {
                let k=pow(1-t,3)
                s.frame.origin.x+=(old.minX-s.frame.minX)*k;s.frame.origin.y+=(old.minY-s.frame.minY)*k
            }
            if s.project.id==flyingProject {continue}
            if s.project.id==drag?.id && drag?.session==nil {
                var placeholder=s.frame
                placeholder.size.height=height(s.project,folded:true)
                let fade=1-(drag?.proximity ?? 0)
                box(placeholder,ink.withAlphaComponent(0.045*fade),Design.radius,muted.withAlphaComponent(0.35*fade))
            }else if s.project.id==peek && drag==nil {
                s.frame.size.height=height(s.project,expanded:true);last=s
            }else if s.frame.intersects(bounds){card(s)}
        }
        if let last {card(last,floating:true)}
        if deck {sidebar()}
        toolbar()
        drawDot(last)
        if let id=detail,let p=model.projects.first(where:{$0.id==id}){sheet(p)}
        if searching{finder()}
        if !notice.isEmpty && drag==nil {
            let w:CGFloat=min(550,CGFloat(notice.count*7+125)),r=Rect(x:bounds.width-24-w,y:bounds.height-62,width:w,height:40)
            box(r,ink,9);text(notice,r.minX+16,r.midY,w-95,13,bg)
            hit(r,.idle)
            if undo != nil {
                text("Undo",r.maxX-74,r.midY,43,13,bg,true)
                hit(Rect(x:r.maxX-80,y:r.minY,width:50,height:40),.undo)
            }
            text("×",r.maxX-25,r.midY,20,17,bg);hit(Rect(x:r.maxX-30,y:r.minY,width:30,height:40),.clearNotice)
        }
    }
    func lift(_ d:DragItem){
        guard let p=project(d.id) else{return}
        if let s=d.session {
            if carry==nil {
                let w=d.source.width
                let surface=CarryView(NSSize(width:w+64,height:122)){ _ in
                    recording=false
                    defer{recording=true}
                    let r=Rect(x:32,y:32,width:w,height:58)
                    NSGraphicsContext.saveGraphicsState()
                    let shadow=NSShadow()
                    shadow.shadowColor=NSColor.black.withAlphaComponent(0.28)
                    shadow.shadowBlurRadius=9
                    shadow.shadowOffset=NSSize(width:0,height:-3)
                    shadow.set()
                    box(r,panel,9,line)
                    NSGraphicsContext.restoreGraphicsState()
                    row(p,s,r)
                }
                carry=surface
                addSubview(surface)
            }
            carry?.point=d.point
            let x=d.point.x-(d.start.x-d.source.minX)
            let y=d.point.y-(d.start.y-d.source.minY)
            carry?.setFrameOrigin(Pt(x:x.rounded()-32,y:y.rounded()-32))
            return
        }

        // Only the drag image folds. Keep the saved stack and column layout intact.
        if carry==nil {
            let size=NSSize(width:columnWidth,height:height(p,folded:true))
            let surface=CarryView(size){ r in
                recording=false
                defer{recording=true}
                card(Slot(project:p,frame:r,col:0),floating:true,folded:true)
            }
            surface.shadow=NSShadow()
            surface.layer?.shadowOpacity=0.23
            surface.layer?.shadowRadius=8
            surface.layer?.shadowOffset=NSSize(width:0,height:-3)
            carry=surface
            addSubview(surface)
        }
        guard let carry else{return}
        carry.point=d.point
        let w=carry.frame.width
        let ratio=(d.start.x-d.source.minX)/max(1,d.source.width)
        let x=min(bounds.maxX-w-6,max(6,d.point.x-min(w-18,max(18,w*ratio))))
        let h=carry.frame.height
        let grab=min(Design.header,max(0,d.start.y-d.source.minY))
        // Lift the card gradually as the pointer approaches the drawer.
        // The release threshold stays fixed, including during a rapid reversal.
        let pocket=dotPocket
        let left=min(pocket.maxX-w-10,max(pocket.minX+10,x))
        let rise = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion ? 0 : (h/2-grab)*d.proximity
        let y=min(bounds.maxY-h-6,max(6,d.point.y-grab-rise))
        let free=Pt(x:x.rounded(),y:y.rounded())
        let dock=Pt(x:left.rounded(),y:(pocket.midY-h/2).rounded())
        if carry.frame.origin == .zero {carry.setFrameOrigin(free)}
        carry.positionProject(at:d.onDeck ? dock:free,inside:d.onDeck)
    }
    func landRow(_ d: DragItem,session:Session,shift:ChatShift) {
        guard let view=carry,let slot=base.first(where:{$0.project.id==d.id}),
              !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion else{return}
        let pos=ChatPosition(project:d.id,chat:session.id)
        rowMotion.landing=pos
        carry=nil
        let end=Pt(x:slot.frame.minX+6-32,y:slot.frame.minY+46+CGFloat(shift.to)*59-32)
        NSAnimationContext.runAnimationGroup { context in
            context.duration=0.135
            context.timingFunction=CAMediaTimingFunction(name:.easeOut)
            view.animator().setFrameOrigin(end)
        } completionHandler:{ [weak self] in
            view.removeFromSuperview()
            if self?.rowMotion.landing == pos {
                self?.rowMotion.landing=nil
                self?.needsDisplay=true
            }
        }
    }
    func lower(){
        rowMotion.clear()
        carry?.removeFromSuperview()
        carry=nil
        drag=nil
    }
    func sidebar(){
        let x=area
        let r=Rect(x:x,y:52,width:285,height:bounds.height-52)
        box(r,rail)
        box(Rect(x:x,y:52,width:1,height:r.height),line)
        hit(r,.rail)
        if deck {
            text("On Deck",x+18,78,190,15,ink,true)
            control(Rect(x:x+245,y:65,width:26,height:26),.rail,"chevron.right")
            let rows = deckRows
            maxDeck=max(0,CGFloat(rows.count)*47+117-bounds.height)
            deckScroll=min(deckScroll,maxDeck)
            NSGraphicsContext.saveGraphicsState();Rect(x:x,y:102,width:285,height:bounds.height-102).clip()
            for (i,row) in rows.enumerated(){
                let a=Rect(x:x+10,y:104+CGFloat(i)*47-deckScroll,width:265,height:41)
                if !a.intersects(bounds) || a.maxY<=102 {continue}
                let target = a.intersection(Rect(x:x,y:102,width:285,height:bounds.height-102))
                let device = row.device
                guard let p = row.project else {
                    let color = device.remote && !device.offline ? blue : secondary
                    if target.contains(pointer) { box(a,selected,8) }
                    drawIcon(device.logo,a.minX+21,a.midY,color)
                    text(device.label,a.minX+41,a.midY,184,13,color,true)
                    icon(foldedDevices.contains(device.id) ? "chevron.right" : "chevron.down",a.maxX-19,a.midY,muted,10)
                    hit(target,.cabinet(device.id))
                    continue
                }
                let over=target.contains(pointer) || highlight==p.id
                let fill = device.remote && !device.offline ? panel.blended(withFraction: 0.08, of: blue) ?? panel : panel
                box(a,over ? selected:fill,8,line);badge(p,a.minX+10,a.minY+9)
                text(p.name,a.minX+41,a.midY,184,13,ink,true)
                hit(target,.project(p.id));control(Rect(x:a.maxX-32,y:a.minY+8,width:25,height:25),.restore(p.id),"arrow.left")
            }
            NSGraphicsContext.restoreGraphicsState()
        }
    }
    func finder(){
        hit(bounds,.dismiss)
        let list=matches, capacity=finderCapacity
        selection=min(selection,max(0,list.count-1))
        searchScroll=max(0,min(selection,max(searchScroll,selection-capacity+1),max(0,list.count-capacity)))
        let w=finderWidth,x=(bounds.width-w)/2
        let extra:CGFloat=projectsOnly ? 0:36
        let h=CGFloat(min(capacity,max(1,list.count)))*46+124+extra
        box(bounds,NSColor.black.withAlphaComponent(0.30))
        let container=Rect(x:x,y:65,width:w,height:h)
        box(container,panel,14,line);hit(container,.idle)
        search.frame=Rect(x:x+16,y:78,width:w-32,height:26)
        let tabWidth=(w-34)/3
        for (i,tab) in [(Target.find,"All"),(.projects,"Projects"),(.sessions,"Session history  ⇧⌘F")].enumerated(){
            let r=Rect(x:x+16+CGFloat(i)*tabWidth,y:114,width:tabWidth-4,height:26)
            let active=projectsOnly ? tab.0 == .projects:tab.0 == .find
            if active || r.contains(pointer){box(r,active ? selected:hover,6)}
            text(tab.1,r.minX,r.midY,r.width,12,active ? ink:muted,active,.center)
            hit(r,tab.0)
        }
        if !projectsOnly {
        for (i,kind) in Activity.allCases.filter({$0 != .completed}).enumerated() {
            let step=(w-26)/4
            activityChip(kind,model.count(kind),Rect(x:x+16+CGFloat(i)*step,y:150,width:step-6,height:26),label:true)
        }
        }
        box(Rect(x:x+16,y:150+extra,width:w-32,height:1),line)
        if list.isEmpty{text("No matches. Try fewer words or search session history.",x+20,177+extra,w-40,13,muted)}
        for (i,item) in list.dropFirst(searchScroll).prefix(capacity).enumerated(){
            let p=item.project, r=Rect(x:x+8,y:155+extra+46*CGFloat(i),width:w-16,height:44)
            let chosen=i+searchScroll==selection
            if chosen || r.contains(pointer){box(r,chosen ? blue.withAlphaComponent(0.13):hover,8)}
            if let chat=item.chat {
                let tint=Activity(rawValue:chat.state).map(activityColor) ?? muted
                icon(Signal(chat.state).icon,r.minX+21,r.midY,tint,14)
                text(chat.displayTitle,r.minX+43,r.midY-8,w-166,13,ink,true)
                let preview=chat.task.isEmpty || chat.task==chat.name || chat.task.hasPrefix("<") ? "":"   ·   "+chat.task.replacingOccurrences(of:"\n",with:" ")
                text(p.name+preview,r.minX+43,r.midY+9,w-166,11.5,muted)
                text(p.id.isEmpty ? "History":Signal(chat.state).label,r.maxX-99,r.midY,82,12,tint,true,.right)
            } else {
                badge(p,r.minX+9,r.midY-12)
                text(p.name,r.minX+43,r.midY,w-(projectsOnly && p.deck ? 260:159),13,ink,true)
                text(p.deck ? "On Deck":"On board",r.maxX-99,r.midY,82,12,muted,false,.right)
            }
            hit(r,.result(p.id,item.chat?.id))
            if projectsOnly && p.deck {
                control(Rect(x:r.maxX-205,y:r.minY+8,width:97,height:28),.restore(p.id),"arrow.left","Restore")
            }
        }
        let item=list.indices.contains(selection) ? list[selection]:nil
        let hint:String
        if let item,item.chat==nil {
            let action=item.project.deck ? "Add to board":"Locate on board"
            hint="Double-click or ↩  "+action+"       Drag to position       esc  Close"
        } else {
            hint=item?.chat.map{"↑ ↓  Navigate       ↩  "+$0.openLabel+"       esc  Close"} ?? "esc  Close"
        }
        text(hint,x+18,65+h-16,w-115,11.5,muted)
        if !list.isEmpty { text(String(selection+1)+" / "+String(list.count),x+w-105,65+h-16,86,11.5,muted,false,.right) }
    }
    func sheet(_ p:Project){
        box(bounds,NSColor.black.withAlphaComponent(0.38));hit(bounds,.dismiss)
        let w=min(bounds.width-100,700),x=(bounds.width-w)/2,h=bounds.height-130
        let frame=Rect(x:x,y:70,width:w,height:h)
        box(frame,panel,14,line);hit(frame,.idle);badge(p,x+19,88)
        text(p.name,x+52,100,w-282,16,ink,true)
        let rows=hiddenOnly ? hidden(p):p.sessions
        control(Rect(x:x+w-217,y:87,width:27,height:27),.projectTool(p.id,"browse"),"magnifyingglass")
        control(Rect(x:x+w-185,y:87,width:102,height:27),.projectTool(p.id,"hidden"),hiddenOnly ? "eye":"eye.slash",hiddenOnly ? "Visible":"Hidden")
        control(Rect(x:x+w-76,y:87,width:26,height:26),.projectTool(p.id,"plus.bubble"),"plus")
        control(Rect(x:x+w-42,y:87,width:26,height:26),.dismiss,"xmark")
        box(Rect(x:x+16,y:127,width:w-32,height:1),line)
        let clip=Rect(x:x+12,y:134,width:w-24,height:h-74)
        detailMax=max(0,CGFloat(rows.count)*59-clip.height);detailScroll=min(detailMax,detailScroll)
        NSGraphicsContext.saveGraphicsState();clip.clip()
        if rows.isEmpty{text(hiddenOnly ? "No hidden sessions":"No sessions",x+26,168,w-52,13,muted)}
        for (i,s) in rows.enumerated(){
            let r=Rect(x:x+12,y:134+CGFloat(i)*59-detailScroll,width:w-24,height:58)
            if !r.intersects(clip){continue}
            if hiddenOnly {
                text(s.name,r.minX+14,r.midY,w-160,13,ink)
                control(Rect(x:r.maxX-101,y:r.minY+14,width:98,height:29),.action(p.id,s.id,"restore"),"eye","Restore")
            }else{row(p,s,r,clip:clip)}
        }
        NSGraphicsContext.restoreGraphicsState()
    }
}
