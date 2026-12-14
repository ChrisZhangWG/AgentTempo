import AppKit
extension BoardCanvas {
    func height(_ p:Project,expanded:Bool=false)->CGFloat {
        let count=stacked.contains(p.id) && !expanded && p.sessions.count>1 ? 1:p.sessions.count
        return 51+CGFloat(max(count,1))*Design.row+(count<p.sessions.count ? 14:0)
    }
    func layoutCards(_ projects:[Project])->[Slot] {
        let width=floor((area-44-Design.gap*CGFloat(columns-1))/CGFloat(columns))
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
        return result
    }
    func card(_ item:Slot,floating:Bool=false){
        let p=item.project,r=item.frame,x=r.minX,y=r.minY,w=r.width
        let over=r.contains(pointer) && drag==nil && detail==nil && !searching
        let receiving=drag?.destination==p.id
        NSGraphicsContext.saveGraphicsState()
        if floating || over {
            let shadow=NSShadow();shadow.shadowColor=NSColor.black.withAlphaComponent(floating ? 0.35:0.16);shadow.shadowBlurRadius=floating ? 15:7;shadow.shadowOffset=NSSize(width:0,height:-3);shadow.set()
        }
        box(r,panel,Design.radius,receiving || highlight==p.id ? blue:over ? selected:line)
        NSGraphicsContext.restoreGraphicsState()
        NSGraphicsContext.saveGraphicsState()
        NSBezierPath(roundedRect:r,xRadius:Design.radius,yRadius:Design.radius).addClip()
        box(Rect(x:x,y:y,width:w,height:38),hover)
        box(Rect(x:x,y:y+37,width:w,height:1),line)
        hit(Rect(x:x,y:y,width:w,height:38),.project(p.id))
        badge(p,x+12,y+7)
        let unread=p.sessions.filter{$0.unread}.count,running=p.sessions.filter{$0.state=="running"}.count,waiting=p.sessions.filter{$0.state=="waiting"}.count
        let count=p.sessions.count
        let summary=waiting>0 ? "\(waiting) needs you":unread>0 ? "\(unread) unread":running>0 ? "\(running) running":"\(count) session"+(count==1 ? "":"s")
        let c=waiting>0 ? orange:unread>0 ? green:running>0 ? blue:muted
        text(p.name,x+43,y+19,w-(over ? 158:136),14,ink,true)
        if over {
            for (i,sym) in ["arrow.up.right.square","tray","rectangle.stack","plus.bubble"].enumerated(){
                control(Rect(x:r.maxX-31-CGFloat(i)*25,y:y+7,width:24,height:24),.projectTool(p.id,sym),sym)
            }
        }else{text(summary,r.maxX-95,y+19,85,11.5,c,unread+running+waiting>0,.right)}
        var rows=p.sessions
        if stacked.contains(p.id) && count>1 && peek != p.id {
            let top=rows.first{$0.pinned} ?? rows.first{$0.state=="waiting"} ?? rows.first{$0.unread} ?? rows.first{$0.state=="running"} ?? rows[0]
            rows=[top]
            for i in [2,1]{let inset=CGFloat(i)*7;box(Rect(x:x+6+inset,y:y+46+inset,width:w-12-inset*2,height:58),panel,9,line)}
        }
        if rows.isEmpty{text("No sessions",x+18,y+73,w-36,12,muted)}
        for (i,s) in rows.enumerated(){
            let rect=Rect(x:x+6,y:y+46+CGFloat(i)*59,width:w-12,height:58)
            if !floating && !rect.intersects(visibleRect){continue}
            if stacked.contains(p.id) && rows.count<count {box(rect,panel,9,line)}
            row(p,s,rect)
            if receiving && drag?.before==s.id{box(Rect(x:x+12,y:rect.minY-1,width:w-24,height:2),blue,1)}
        }
        if receiving && drag?.before==nil{box(Rect(x:x+12,y:r.maxY-5,width:w-24,height:2),blue,1)}
        NSGraphicsContext.restoreGraphicsState()
    }
    func paint(_ dirty:Rect){
        if dirty.width<=22 && dirty.height<=24 && detail==nil && !searching && drag==nil && !deck && peek==nil && notice.isEmpty && dirty.minY>53 {
            let old = recording
            recording=false
            defer{recording=old}
            bg.setFill();dirty.fill()
            for s in slots where s.frame.intersects(dirty){card(s)}
            return
        }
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
            if s.project.id==drag?.id && drag?.session==nil {
                box(s.frame,blue.withAlphaComponent(0.055),12,blue.withAlphaComponent(0.5))
            }else if s.project.id==peek && drag==nil {
                s.frame.size.height=height(s.project,expanded:true);last=s
            }else if s.frame.intersects(bounds){card(s)}
        }
        if let last {card(last,floating:true)}
        sidebar()
        toolbar()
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
        let w=base.first?.frame.width ?? 340
        let x=d.point.x-min(w-20,max(20,d.start.x-d.source.minX))
        if carry==nil {
            let h=d.session == nil ? min(height(p),bounds.height+24):58
            let surface=CarryView(NSSize(width:w+64,height:h+64)){ _ in
                recording=false
                defer{recording=true}
                let r=Rect(x:32,y:32,width:w,height:h)
                if let s=d.session{box(r,hover,10,blue);row(p,s,r)}
                else{card(Slot(project:p,frame:r,col:0),floating:true)}
            }
            carry=surface
            addSubview(surface)
        }
        carry?.point=d.point
        carry?.setFrameOrigin(Pt(x:x.rounded()-32,y:d.point.y.rounded()-51))

    }
    func lower(){
        carry?.removeFromSuperview()
        carry=nil
        drag=nil
    }
    func sidebar(){
        let x=area
        let open=deck || (drag != nil && drag?.session==nil)
        let width:CGFloat=deck ? 285:open ? (drag?.onDeck==true ? 140:98):44
        let r=Rect(x:bounds.width-width,y:52,width:width,height:bounds.height-52)
        box(r,drag?.onDeck==true ? blue.withAlphaComponent(0.17):rail)
        box(Rect(x:r.minX,y:52,width:1,height:r.height),line)
        hit(r,.rail)
        if deck{
            text("On Deck",x+18,78,190,15,ink,true)
            control(Rect(x:x+245,y:65,width:26,height:26),.rail,"chevron.right")
            maxDeck=max(0,CGFloat(deckItems.count)*47+117-bounds.height)
            deckScroll=min(deckScroll,maxDeck)
            NSGraphicsContext.saveGraphicsState();Rect(x:x,y:102,width:285,height:bounds.height-102).clip()
            for (i,p) in deckItems.enumerated(){
                let a=Rect(x:x+10,y:104+CGFloat(i)*47-deckScroll,width:265,height:41)
                if !a.intersects(bounds) || a.maxY<=102 {continue}
                let over=a.contains(pointer) || highlight==p.id
                box(a,over ? selected:panel,8,line);badge(p,a.minX+10,a.minY+9)
                text(p.name,a.minX+41,a.midY,184,13,ink,true)
                hit(a,.project(p.id));control(Rect(x:a.maxX-32,y:a.minY+8,width:25,height:25),.restore(p.id),"arrow.left")
            }
            NSGraphicsContext.restoreGraphicsState()
        }else if open {
            icon("tray",r.midX,92,blue,18);text("On Deck",r.minX,118,r.width,13,blue,true,.center)
        }else{icon("chevron.left",x+22,77,muted,10)}
    }
    func finder(){
        hit(bounds,.dismiss)
        let list=matches
        let w:CGFloat=480,x=(bounds.width-w)/2
        let h=CGFloat(min(8,max(1,list.count)))*42+84
        box(bounds,NSColor.black.withAlphaComponent(0.25))
        box(Rect(x:x,y:73,width:w,height:h),panel,12,line)
        search.frame=Rect(x:x+14,y:87,width:w-28,height:25)
        if list.isEmpty{text("No matching projects",x+20,144,w-40,13,muted)}
        for (i,p) in list.dropFirst(searchScroll).prefix(8).enumerated(){
            let r=Rect(x:x+8,y:123+42*CGFloat(i),width:w-16,height:40)
            if i+searchScroll==selection || r.contains(pointer){box(r,hover,7)}
            badge(p,r.minX+8,r.minY+8);text(p.name,r.minX+43,r.midY,w-159,13,ink,true)
            text(p.deck ? "On Deck":"On board",r.maxX-95,r.midY,82,12,muted,false,.right)
            hit(r,.result(p.id))
        }
        text("↑ ↓  Navigate       ↩  Locate       esc  Close",x+18,73+h-17,w-36,11,muted)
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
            }else{row(p,s,r)}
        }
        NSGraphicsContext.restoreGraphicsState()
    }
}
