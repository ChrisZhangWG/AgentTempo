import AppKit
import SQLite3

// Only the selected ID is read. Never use app-wide notifications for Dot.
enum DotSelection {
    static func current(in url:URL)->String? {
        var db:OpaquePointer?
        defer {sqlite3_close(db)}
        guard sqlite3_open_v2(url.path,&db,SQLITE_OPEN_READONLY,nil)==SQLITE_OK else{return nil}
        var statement:OpaquePointer?
        defer {sqlite3_finalize(statement)}
        let sql="SELECT value FROM settings WHERE key='last-observed-cloud-pet-selection-v1' LIMIT 2"
        guard sqlite3_prepare_v2(db,sql,-1,&statement,nil)==SQLITE_OK,
              sqlite3_step(statement)==SQLITE_ROW,let value=sqlite3_column_text(statement,0),
              let dict=try? JSONDecoder().decode([String:String].self,from:Data(String(cString:value).utf8)),
              dict.count==1,sqlite3_step(statement)==SQLITE_DONE else{return nil}
        return dict.values.first
    }
}

extension Desktop {
    func windowDidBecomeKey(_ notification:Notification){canvas?.refreshDot()}
}

@MainActor struct DotPortrait {
    let id:String
    let name:String
    let image:NSImage?

    static func selectedID()->String {
        if Runtime.benchmark {return "fixture"}
        let url=FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".codex/.codex-global-state.sqlite")
        return DotSelection.current(in:url) ?? ""
    }
    init(_ id:String){
        self.id=id
        let folder=Runtime.benchmark ? Bundle.main.bundleURL.appendingPathComponent("Dot") :
            FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support/AgentTempo/Dot")
        if !id.isEmpty,id.utf8.count<=80,id.allSatisfy({$0.isLetter || $0.isNumber || $0=="-" || $0=="_"}),
           let bytes=try? Data(contentsOf:folder.appendingPathComponent("names.json")),
           let names=try? JSONDecoder().decode([String:String].self,from:bytes),let label=names[id],
           let portrait=NSImage(contentsOf:folder.appendingPathComponent(id+".png")) {
            name="Dot · "+label;image=portrait
        }else{name="Dot";image=nil}
    }
}

extension BoardCanvas {
    func refreshDot(){
        let id=DotPortrait.selectedID()
        guard dotID != id else{return}
        let portrait=DotPortrait(id)
        dotID=id;dotName=portrait.name
        dotImage=portrait.image ?? NSImage(systemSymbolName:"bubble.left",accessibilityDescription:"Dot")
        needsDisplay=true
    }
    var dotHome:Rect {Rect(x:floor(bounds.midX)-22,y:bounds.height-51,width:44,height:44)}
    // Measure from the fully open target so growth never moves the release threshold.
    var dotDrop:Rect {
        let w=min(bounds.width-16,max(columnWidth+64,min(680,max(420,floor(bounds.width*0.5)))))
        let h=min(252,max(Design.row+165,floor(bounds.height*0.24)))
        return Rect(x:floor(bounds.midX-w/2),y:bounds.maxY-h,width:w,height:h)
    }
    func drawerFrame(at grip:Pt,reduceMotion:Bool)->Rect {
        let full=dotDrop
        guard !reduceMotion else{return full}
        let dx=max(0,abs(grip.x-full.midX)-full.width/2)
        let dy=max(0,full.minY-grip.y)
        let reach=max(160,min(560,(full.minY-52)*0.9))
        let t=max(0,1-hypot(dx,dy)/reach)
        let growth=t*t*(3-2*t)
        let width=full.width-(full.width-min(284,full.width))*(1-growth)
        let height=full.height-(full.height-66)*(1-growth)
        return Rect(x:full.midX-width/2,y:full.maxY-height,width:width,height:height)
    }
    private func pocket(in r:Rect)->Rect {
        Rect(x:r.minX+20,y:r.minY+12,width:r.width-40,height:max(0,r.height-78))
    }
    var dotPocket:Rect {pocket(in:dotDrop)}
    private func drawDrawer(_ frame:Rect,active:Bool,amount:CGFloat){
        let outer=frame.insetBy(dx:5,dy:5)
        let pocket=pocket(in:frame)
        NSGraphicsContext.saveGraphicsState()
        let shadow=NSShadow()
        shadow.shadowBlurRadius=18
        shadow.shadowColor=NSColor.black.withAlphaComponent(theme==1 ? 0.32:0.12)
        shadow.shadowOffset=NSSize(width:0,height:2)
        shadow.set()
        box(outer,panel,18)
        NSGraphicsContext.restoreGraphicsState()
        let edge=muted.withAlphaComponent(0.2+0.15*amount)
        box(outer,NSColor.clear,18,edge)
        // Reveal the recess first, then fade in its contents as they fit.
        if pocket.height>0 {
            let reveal=min(1,pocket.height/24)
            let radius=min(Design.radius,pocket.height/2)
            box(pocket,bg.withAlphaComponent(reveal),radius)
            box(pocket,ink.withAlphaComponent(reveal*(0.012+amount*0.035)),radius)
            let hint=active ? 0:max(0,1-amount*1.2)
            let glyph=hint*min(1,max(0,(pocket.height-40)/22))
            let label=hint*min(1,max(0,(pocket.height-72)/22))
            if glyph>0 {
                let cy=pocket.midY-13*label
                box(Rect(x:pocket.midX-19,y:cy-19,width:38,height:38),muted.withAlphaComponent(0.10*glyph),19)
                icon("tray.and.arrow.down",pocket.midX,cy,secondary.withAlphaComponent(glyph),18)
            }
            if label>0 {
                text("Drop project here",pocket.minX,pocket.midY+23,pocket.width,14,secondary.withAlphaComponent(label),true,.center)
            }
        }
        let y=dotHome.midY-3
        text("On Deck",outer.midX-138,y,104,13,secondary,true,.right)
        if active {
            icon("checkmark.circle.fill",outer.midX+41,y,green,14)
            text("Release to store",outer.midX+54,y,114,13,secondary,true)
        } else {
            box(Rect(x:outer.midX+34,y:y-10,width:31,height:20),hover,5,line)
            text("esc",outer.midX+34,y,31,11,muted,false,.center)
            text("Cancel",outer.midX+72,y,72,13,muted)
        }
    }
    func drawDot(_ last:Slot?){
        let r=dotHome
        let dragging=drag?.session==nil && drag?.fromSearch==false && drag.flatMap{project($0.id)}?.deck==false
        let moving=dotFlight != nil
        let clear = !slots.contains{$0.frame.intersects(r)} && last?.frame.intersects(r) != true
        let available = !reading && !searching && detail==nil && !deck
        let idle=available && !moving && drag==nil && notice.isEmpty && clear && slide.isEmpty
        let tip=idle ? r:Rect.zero
        if dotRegion != tip {
            if let tag=dotTag {removeToolTip(tag);dotTag=nil}
            dotRegion=tip
            if idle {dotTag=addToolTip(r,owner:self,userData:nil)}
        }
        guard available,(idle || dragging || moving),let image=dotImage else{return}
        if idle {hit(r,.dot)}
        let over=idle && r.contains(pointer)
        let active=drag?.onDeck==true
        let motion = !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        let amount=drag?.proximity ?? 0
        if dragging,let drag {
            drawDrawer(drawerFrame(at:drag.point,reduceMotion:!motion),active:active,amount:amount)
        } else if moving || over {
            box(r,panel,22,line)
            box(r,ink.withAlphaComponent(0.04),22)
        }
        let size:CGFloat=dotName=="Dot" ? 26 : (over && motion ? 40:36)
        let scale=size/max(1,image.size.width,image.size.height)
        let w=round(image.size.width*scale),h=round(image.size.height*scale)
        let target=Rect(x:floor(r.midX-w/2),y:r.maxY-4-h,width:w,height:h)
        if dotName=="Dot" {icon("bubble.left",r.midX,r.midY,secondary,21)}
        else {image.draw(in:target,from:.zero,operation:.sourceOver,fraction:pressed == .dot ? 0.8:1,respectFlipped:true,hints:[.interpolation:NSImageInterpolation.high.rawValue])}
    }

    // Snapshot once. AppKit animates the layer without re-laying out the board.
    func dotCard(_ p:Project,_ rect:Rect)->CarryView {
        let h=min(rect.height,max(44,bounds.maxY-rect.minY))
        let view=CarryView(NSSize(width:rect.width,height:h)){ _ in
            recording=false
            defer {recording=true}
            card(Slot(project:p,frame:Rect(origin:.zero,size:rect.size),col:0))
        }
        view.setFrameOrigin(rect.origin)
        return view
    }
    func presentFromDot(_ id:String){
        guard !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion else{return}
        slide.removeAll();transition?.invalidate()
        var layout=layoutCards(focus)
        if scroll>maxScroll {scroll=maxScroll;layout=layoutCards(focus)}
        guard let s=layout.first(where:{$0.project.id==id}),s.frame.intersects(bounds) else{return}
        fly(dotCard(s.project,s.frame),id:id,restoring:true)
    }
    func fly(_ view:CarryView,id:String,restoring:Bool){
        guard !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion else{view.removeFromSuperview();return}
        dotFlight?.removeFromSuperview()
        dotFlight=view;flyingProject=id
        let full=view.frame
        let scale=min(30/full.width,24/full.height)
        let small=Rect(x:dotHome.midX-full.width*scale/2,y:dotHome.midY-full.height*scale/2,
                       width:full.width*scale,height:full.height*scale)
        if view.superview==nil {addSubview(view)}
        // Keep the snapshot at full resolution even at the start of the flight.
        view.displayIfNeeded()
        view.frame=restoring ? small:full
        view.alphaValue=restoring ? 0.35:1
        needsDisplay=true
        NSAnimationContext.runAnimationGroup { context in
            context.duration=restoring ? 0.24:0.21
            context.timingFunction=CAMediaTimingFunction(name:restoring ? .easeOut:.easeInEaseOut)
            view.animator().frame=restoring ? full:small
            view.animator().alphaValue=restoring ? 1:0
        } completionHandler:{ [weak self] in
            view.removeFromSuperview()
            guard let self,self.dotFlight===view else{return}
            self.dotFlight=nil;self.flyingProject=nil;self.needsDisplay=true
        }
    }
    @objc func view(_ view:NSView,stringForToolTip tag:NSView.ToolTipTag,point:NSPoint,userData:UnsafeMutableRawPointer?)->String{
        if tag==searchTag {return searching || drag != nil || detail != nil ? "":"Search projects and sessions (⌘F)"}
        return dotName
    }
}
