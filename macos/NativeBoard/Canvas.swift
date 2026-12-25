import AppKit

typealias Rect = NSRect
typealias Pt = NSPoint
struct Slot {let project:Project;var frame:Rect;let col:Int}
enum Target:Equatable {
    case cabinet(String),dot,boardTab,reader,writer,clearNotice,idle,bar,find,sessions,projects,theme(Int),refresh,rail,deck,project(String),projectTool(String,String),row(String,String),status(String,String),action(String,String,String),result(String,String?),activity(Activity),locateActivity(Activity),restore(String),dismiss,undo
}
struct DragItem {
    let id:String, start:Pt, source:Rect
    var point:Pt
    var index:Int?
    var column:Int?
    var fromSearch=false
    var onDeck=false
    var proximity:CGFloat=0
    var session:Session?
    var shift: ChatShift?
    var destination:String?
    var before:String?
}
@MainActor final class BoardCanvas:NSView,NSSearchFieldDelegate {
    let model:Model
    let defaults = UserDefaults.standard
    var theme:Int = 1
    var colors:[NSColor] { Design.palettes[theme] }
    var bg:NSColor{colors[0]};var panel:NSColor{colors[1]};var rail:NSColor{colors[2]}
    var ink:NSColor{colors[3]};var secondary:NSColor{colors[4]};var muted:NSColor{colors[5]}
    var quiet:NSColor{colors[6]};var line:NSColor{colors[7]};var hover:NSColor{colors[8]};var selected:NSColor{colors[9]}
    var blue:NSColor{colors[10]};var green:NSColor{colors[11]};var orange:NSColor{colors[12]}
    var regions=[(Rect,Target)](),pointer=Pt(x:-1,y:-1),pressed=Target.idle,origin=Pt.zero
    var scroll:CGFloat=0,deckScroll:CGFloat=0,maxScroll:CGFloat=0,maxDeck:CGFloat=0
    var deck=false,peek:String?,detail:String?,hiddenOnly=false,highlight:String?,notice="",undo:(()->Void)?
    var search=NSSearchField(),searching=false,query="",selection=0
    var spotlight:ChatSpotlight?,lastSpot:ChatSpotlight?
    var revealed=Set<String>()
    var activityFilter:Activity?
    var filter:QuickFind { QuickFind(query,filter:activityFilter) }
    var projectsOnly=false
    private var historyCache:(terms:[String],hits:[QuickFind.Hit])?
    var matches:[QuickFind.Hit] {
        let f=filter
        if projectsOnly {
            return model.projects.filter(f.projectMatch).map{QuickFind.Hit(project:$0,chat:nil)}
        }
        let local=f.results(model.projects)
        guard f.activity==nil,!f.terms.isEmpty,let index=model.index else{return local}
        if let cached=historyCache,cached.terms==f.terms{return local+cached.hits}
        let extra=f.history(index,excluding:Set(model.projects.flatMap{$0.sessions.map(\.id)}))
        historyCache=(f.terms,extra)
        return local+extra
    }
    var finderCapacity:Int { min(8,max(1,Int((bounds.height-238)/46))) }
    var finderWidth:CGFloat { min(590,bounds.width-48) }
    var dotImage:NSImage?,dotID:String?,dotName="Dot",dotRegion=Rect.zero
    var dotTag:NSView.ToolTipTag?
    var reading=false
    var openReader:((ReaderMode)->Void)?
    var library:SessionLibrary?
    override func acceptsFirstMouse(for event:NSEvent?)->Bool{true}
    var carry:CarryView?
    let searchButton=Rect(x:425,y:11,width:36,height:30)
    var searchTag:NSView.ToolTipTag?
    var dotFlight:CarryView?
    var flyingProject:String?
    let rowMotion = BoardRowMotion()
    var stacked=Set<String>(),manual=[String:Int](),drag:DragItem?,base=[Slot](),slots=[Slot]()
    var keyboard:(String,String)?,toastID=0,highlightID=0
    var fonts=[Int:NSFont](),icons=[String:NSImage](),ages=[String:String]()
    var slide=[String:Rect](),since:TimeInterval=0,transition:Timer?
    var focus:[Project]{model.pendingFocus ?? model.focus}
    var area:CGFloat{bounds.width - (deck ? 285:0)}
    var columns:Int{max(1,Int((area-30)/314))}
    override var isFlipped:Bool{true}
    override var acceptsFirstResponder:Bool{true}
    override var isOpaque:Bool{true}
    init(_ model:Model,frame:Rect){
        self.model=model
        super.init(frame:frame)
        if !Runtime.benchmark {
            if let url=Bundle.main.url(forResource:"Initial",withExtension:"plist"),
               let bytes=try? Data(contentsOf:url),
               let values=try? PropertyListSerialization.propertyList(from:bytes,format:nil) as? [String:Any] {
                defaults.register(defaults:values)
            }
            theme = Design.boardTheme(defaults.object(forKey:"palette") as? Int ?? 1)
            stacked = Set(defaults.stringArray(forKey:"stacks") ?? [])
            manual = defaults.dictionary(forKey:"lanes") as? [String:Int] ?? [:]
        }
        wantsLayer=true
        search.delegate=self;search.placeholderString="Search projects, sessions, previews or IDs";search.font=Design.font(13)
        search.isHidden=true;addSubview(search)
        searchTag=addToolTip(searchButton,owner:self,userData:nil)
        addTrackingArea(NSTrackingArea(rect:.zero,options:[.activeAlways,.mouseMoved,.mouseEnteredAndExited,.inVisibleRect],owner:self))
        refreshDot()
        sync()
    }
    override func draw(_ dirtyRect:Rect){
        // Printing and bitmap captures need a real, static arc in their context.
        guard NSGraphicsContext.current?.isDrawingToScreen==true else {paint(dirtyRect);return}
        CATransaction.begin();CATransaction.setDisableActions(true)
        usedArcs=0
        drawClip = dirtyRect
        lastCounts = model.activeSignals
        lastToolbar = (model.connection,model.feedback,windowsStatus)
        animateArcs = !reading && !searching && drag==nil && !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        paint(dirtyRect)
        drawClip = nil
        animateArcs=false
        while arcs.count>usedArcs {arcs.removeLast().removeFromSuperlayer()}
        CATransaction.commit()
    }
    override func mouseMoved(with e:NSEvent){move(e)}
    override func mouseExited(with e:NSEvent){pointer=Pt(x:-1,y:-1);peek=nil;needsDisplay=true}
    override func mouseDown(with e:NSEvent){down(e)}
    override func mouseUp(with e:NSEvent){up(e)}
    override func mouseDragged(with e:NSEvent){dragged(e)}
    override func rightMouseDown(with e:NSEvent){context(e)}
    override func keyDown(with e:NSEvent){if !key(e){super.keyDown(with:e)}}
    override func scrollWheel(with e:NSEvent){wheel(e)}
    override func cancelOperation(_ sender:Any?){cancel()}
    var detailScroll:CGFloat=0,detailMax:CGFloat=0, searchScroll=0
    var deckItems:[Project]{model.projects.filter{$0.deck}}
    var foldedDevices = Set<String>()
    var deckRows: [(device: ProjectDevice, project: Project?)] {
        DeviceGroup.groups(deckItems).flatMap { group -> [(ProjectDevice,Project?)] in
            var rows: [(ProjectDevice,Project?)] = [(group.device,nil)]
            if !foldedDevices.contains(group.id) {
                rows += group.projects.map { (group.device, $0) }
            }
            return rows
        }
    }
    required init?(coder:NSCoder){fatalError()}
    private var lastCounts = [Int]()
    private var lastToolbar:(String,Model.RefreshFeedback,WindowsStatus)?
    private var drawClip:Rect?
    func sync(){
        historyCache=nil
        guard !reading else{return}
        let previousAges=ages
        ages=[:]
        let current=focus
        guard !needsDisplay, !deck, !searching, detail==nil, drag==nil, peek==nil,
              notice.isEmpty, slide.isEmpty, current.count==slots.count,
              lastCounts==model.activeSignals, let lastToolbar, lastToolbar == (model.connection,model.feedback,windowsStatus)
        else { needsDisplay=true;return }
        // Invalidate only cards whose contents changed. A size or order change
        // can move other cards, so it still takes the normal full layout path.
        for (slot,project) in zip(slots,current) {
            guard slot.project.id==project.id,slot.project.sessions.count==project.sessions.count else {
                needsDisplay=true;return
            }
            if !slot.frame.intersects(bounds) {continue}
            if slot.project != project || project.sessions.contains(where:{ session in
                guard let old=previousAges[session.id] else{return false}
                return old != age(session)
            }) {
                setNeedsDisplay(slot.frame.insetBy(dx:-2,dy:-2))
            }
        }
        // Keep timestamps for rows skipped by a no-op refresh.
        if !needsDisplay { ages=previousAges }
    }

    // Only the arc rotates. Keep the track and all text in the board backing store.
    private var arcs=[CAShapeLayer]()
    private var usedArcs=0
    private var animateArcs=false
    func clearSpinners(){
        for arc in arcs {arc.removeFromSuperlayer()}
        arcs.removeAll()
    }
    private func spinner(at center:Pt, color:NSColor, clip:Rect?) {
        let area=Rect(x:center.x-7,y:center.y-7,width:14,height:14)
        let visible=clip ?? Rect(x:0,y:52,width:self.area,height:max(0,bounds.height-52))
        var live=animateArcs && recording && visible.contains(area) && (detail==nil || clip != nil)
        if live,let peek,clip==nil,let slot=slots.first(where:{$0.project.id==peek}),!slot.frame.contains(center) {
            let overlay=Rect(origin:slot.frame.origin,size:NSSize(width:slot.frame.width,height:height(slot.project,expanded:true)))
            live = !overlay.intersects(area)
        }
        if live && !notice.isEmpty && center.y>bounds.height-70 {live=false}
        guard live,let layer else {
            let arc=NSBezierPath()
            let start=CGFloat(ProcessInfo.processInfo.systemUptime*300).truncatingRemainder(dividingBy:360)
            arc.appendArc(withCenter:center,radius:5.5,startAngle:start,endAngle:start+95)
            color.setStroke();arc.lineWidth=1.7;arc.lineCapStyle = .round;arc.stroke()
            return
        }
        if usedArcs==arcs.count {
            let arc=CAShapeLayer()
            arc.bounds=Rect(x:0,y:0,width:16,height:16)
            let path=CGMutablePath()
            path.addArc(center:Pt(x:8,y:8),radius:5.5,startAngle:0,endAngle:95 * .pi / 180,clockwise:false)
            arc.path=path;arc.fillColor=nil;arc.lineWidth=1.7;arc.lineCap = .round
            layer.addSublayer(arc)
            // 25 degrees per frame, five turns in six seconds, as before.
            let spin=CAKeyframeAnimation(keyPath:"transform.rotation.z")
            spin.values=(0..<72).map{Double($0)*Double.pi*25/180}
            spin.calculationMode = .discrete;spin.duration=6;spin.repeatCount = .infinity
            spin.beginTime=floor(CACurrentMediaTime()/6)*6
            arc.add(spin,forKey:"spin")
            arcs.append(arc)
        }
        let arc=arcs[usedArcs];usedArcs+=1
        arc.position=center;arc.strokeColor=color.cgColor
        arc.contentsScale=window?.backingScaleFactor ?? 2
    }
    func font(_ size:CGFloat,_ strong:Bool)->NSFont{
        let k=Int(size*4)+(strong ? 1:0)
        if let f=fonts[k]{return f}
        let f=Design.font(size,strong);fonts[k]=f;return f
    }
    func box(_ r:Rect,_ c:NSColor,_ radius:CGFloat=0,_ border:NSColor?=nil){
        let p=NSBezierPath(roundedRect:r,xRadius:radius,yRadius:radius)
        c.setFill();p.fill()
        if let border {border.setStroke();p.lineWidth=1;p.stroke()}
    }
    private static let paragraphs:[NSTextAlignment:NSParagraphStyle] = {
        var map=[NSTextAlignment:NSParagraphStyle]()
        for alignment in [NSTextAlignment.left,.center,.right] {
            let p=NSMutableParagraphStyle();p.lineBreakMode = .byTruncatingTail;p.alignment=alignment
            map[alignment]=p
        }
        return map
    }()
    @discardableResult func text(_ s:String,_ x:CGFloat,_ cy:CGFloat,_ w:CGFloat,_ size:CGFloat,_ color:NSColor,_ bold:Bool=false,_ align:NSTextAlignment = .left,measure:Bool=false)->CGFloat{
        guard w>1 else{return 0}
        if recording,let drawClip,!drawClip.intersects(Rect(x:x-4,y:cy-24,width:w+8,height:48)){return 0}
        let f=font(size,bold)
        let para=Self.paragraphs[align] ?? NSParagraphStyle.default
        let style:[NSAttributedString.Key:Any]=[.font:f,.foregroundColor:color,.paragraphStyle:para]
        let str=s as NSString
        let h=ceil(f.ascender-f.descender+f.leading)
        str.draw(in:Rect(x:x,y:(cy-h/2).rounded(.down),width:w,height:h+3),withAttributes:style)
        return measure ? min(w,ceil(str.size(withAttributes:style).width)) : 0
    }
    func icon(_ name:String,_ x:CGFloat,_ y:CGFloat,_ c:NSColor,_ size:CGFloat=12){
        if recording,let drawClip,!drawClip.insetBy(dx:-32,dy:-32).contains(Pt(x:x,y:y)){return}
        let k=name+String(describing:size)
        if icons[k]==nil{icons[k]=NSImage(systemSymbolName:name,accessibilityDescription:nil)?.withSymbolConfiguration(.init(pointSize:size,weight:.regular))}
        guard let image=icons[k] else{return}
        drawIcon(image,x,y,c)
    }
    func drawIcon(_ image:NSImage,_ x:CGFloat,_ y:CGFloat,_ c:NSColor){
        let r=Rect(x:x-image.size.width/2,y:y-image.size.height/2,width:image.size.width,height:image.size.height)
        let g=NSGraphicsContext.current!.cgContext
        g.beginTransparencyLayer(in:r.insetBy(dx:-1,dy:-1),auxiliaryInfo:nil)
        image.draw(in:r,from:.zero,operation:.sourceOver,fraction:1,respectFlipped:true,hints:nil)
        c.setFill();r.fill(using:.sourceIn);g.endTransparencyLayer()
    }
    var recording=true
    func hit(_ r:Rect,_ a:Target){if recording{regions.append((r,a))}}
    func at(_ p:Pt)->Target{regions.last{$0.0.contains(p)}?.1 ?? .idle}
    func control(_ r:Rect,_ a:Target,_ symbol:String,_ label:String="",_ size:CGFloat=12){
        let over=r.contains(pointer) && drag==nil
        if over{box(r,selected,Design.control)}
        hit(r,a)
        var color=over ? ink:secondary
        if a == .refresh {
            switch model.refreshButton {
            case .loading: color=blue
            case .updated: color=green
            case .failed,.localOnly: color=orange
            case .idle: break
            }
        }
        icon(symbol,label.isEmpty ? r.midX:r.minX+13,r.midY,color,size)
        if !label.isEmpty{text(label,r.minX+26,r.midY,r.width-27,13,color)}
    }
    func badge(_ p:Project,_ x:CGFloat,_ y:CGFloat){
        let c = p.device.remote && !p.device.offline ? blue : muted
        box(Rect(x:x,y:y,width:23,height:23),c.withAlphaComponent(0.11),6)
        drawIcon(p.device.logo,x+11.5,y+11.5,c)
        if p.device.offline { icon("minus.circle.fill",x+20,y+21,muted,9) }
        if let color=p.sessions.contains(where:{$0.state=="waiting"}) ? orange:p.sessions.contains(where:{$0.state=="running"}) ? blue:nil {
            box(Rect(x:x+18,y:y-3,width:8,height:8),color,4,hover)
        }
    }
    func activityColor(_ kind:Activity) -> NSColor {
        switch kind {case .waiting:return orange;case .unread,.completed:return green;default:return blue}
    }
    func activityChip(_ kind:Activity,_ count:Int,_ r:Rect, label:Bool=false) {
        let tint=activityColor(kind), active=searching && filter.activity==kind
        let over=r.contains(pointer) && (!searching || label)
        box(r,tint.withAlphaComponent(active || over ? 0.19:0.08),7,active ? tint:nil)
        icon(kind.symbol,r.minX+13,r.midY,tint,12)
        text((label ? kind.title+"  ":"")+(count>99 ? "99+":String(count)),r.minX+24,r.midY,r.width-25,11.5,tint,true)
        hit(r,label ? .activity(kind):.locateActivity(kind))
    }
    var saveLabel:String {
        model.connection.contains("Offline") ? "Offline" : model.connection.contains("Reconnect") ? "Reconnecting…" : "Saved on this Mac"
    }
    var windowsStatus: WindowsStatus {
        WindowsStatus(connection:model.connection,hosts:model.index?.online ?? [:])
    }
    var windowsFrame: Rect {
        let refreshWidth: CGFloat = bounds.width >= 1138 ? 110 : 38
        return Rect(x:bounds.width-14-refreshWidth-62-36,y:14,width:24,height:24)
    }
    func toolbar(){
        let w=bounds.width
        box(Rect(x:0,y:0,width:w,height:52),panel);box(Rect(x:0,y:51,width:w,height:1),line)
        hit(Rect(x:0,y:0,width:w,height:52),.bar)
        text("AgentTempo",88,19,110,13,ink,true)
        text(saveLabel,88,34,111,11.5,muted)
        let full=w>=1138
        let refreshWidth:CGFloat=full ? 110:38
        let start=windowsFrame.maxX+12
        let over=searchButton.contains(pointer) && drag==nil
        box(searchButton,over ? selected:hover,7,line)
        icon("magnifyingglass",searchButton.midX,searchButton.midY,over ? ink:secondary,14)
        hit(searchButton,.find)
        // Keep the three workspace hit areas aligned with Reader's .routes.
        // The longer Board label gets 8 extra points. Match the visible
        // text-to-icon gaps, including the inset of the Search glyph.
        let boardTab=Rect(x:203,y:11,width:72,height:30)
        let readTab=Rect(x:boardTab.maxX+8,y:11,width:64,height:30)
        box(boardTab,selected,6)
        icon("square.grid.2x2",216,26,ink,12)
        text("Board",229,26,46,13,ink,true)
        hit(boardTab,.boardTab)
        control(readTab,.reader,"book","Read",13)
        control(readTab.offsetBy(dx:72,dy:0),.writer,"pencil","Write",13)
        var chipX = searchButton.maxX + 9
        for kind in Activity.toolbar {
            let count = model.count(kind)
            let width:CGFloat=count>9 ? 54:43
            guard count > 0, chipX+width < windowsFrame.minX-5 else { continue }
            activityChip(kind,count,Rect(x:chipX,y:13,width:width,height:26))
            chipX += width+5
        }
        let win=windowsFrame, status=windowsStatus
        drawIcon(ProjectDevice.windowsLogo,win.minX+11.5,win.minY+11.5,status == .offline ? muted:secondary)
        let light=Rect(x:win.minX+15,y:win.minY+15,width:7,height:7)
        box(light.insetBy(dx:-1.5,dy:-1.5),panel,5)
        box(light,status == .online ? green : status == .connecting ? orange : quiet,3.5)
        box(Rect(x:start,y:12,width:56,height:28),hover,8,line)
        for (i,sym) in ["sun.max","moon"].enumerated(){
            let a=Rect(x:start+2+CGFloat(i)*26,y:14,width:26,height:24)
            if theme==i || a.contains(pointer){box(a,theme==i ? panel:selected,6)}
            icon(sym,a.midX,26,theme==i ? ink:quiet,11);hit(a,.theme(i))
        }
        let refresh=model.refreshButton.display
        control(Rect(x:start+62,y:11,width:refreshWidth,height:30),.refresh,refresh.icon,full ? refresh.title:"",11)
    }
    func age(_ s:Session)->String{
        if let t=ages[s.id]{return t}
        guard let row=model.index?.rows[s.id],let at=row.latestMessageAt ?? row.nativeActivityAt ?? row.recencyAt.map({$0*1000}) else{return ""}
        let m=Int(((Date().timeIntervalSince1970-at/1000)/60).rounded())
        let h=Int((Double(m)/60).rounded()),d=Int((Double(h)/24).rounded())
        let t=m<1 ? "now":m<60 ? "\(m)m":h<24 ? "\(h)h":d<30 ? "\(d)d":Date(timeIntervalSince1970:at/1000).formatted(.dateTime.day().month(.abbreviated))
        ages[s.id]=t;return t
    }
    func row(_ p:Project,_ s:Session,_ r:Rect,clip:Rect?=nil){
        let x=r.minX,y=r.minY,active=r.contains(pointer) && drag==nil && !searching && (detail==nil || detail==p.id)
        let focus=keyboard?.0==p.id && keyboard?.1==s.id
        if active || s.pinned || focus {box(r,active || focus ? selected:hover,8,focus ? blue.withAlphaComponent(0.7):nil)}
        if ["running","waiting","unread"].contains(s.state) {
            box(Rect(x:x+1,y:y+11,width:2,height:30),s.state=="running" ? blue:s.state=="waiting" ? orange:green,1)
        }
        if let spot=spotlight {
            let position=ChatPosition(project:p.id,chat:s.id)
            if spot.matches.contains(position) {
                let tint=activityColor(spot.kind ?? .running)
                box(r.insetBy(dx:1,dy:1),tint.withAlphaComponent(position==spot.target ? 0.30:0.17),8,tint)
            }
        }
        hit(r,.row(p.id,s.id))
        let strong=["unread","waiting","running"].contains(s.state)
        let c=s.state=="unread" ? green:s.state=="waiting" ? orange:s.state=="running" ? blue:quiet
        let name=Signal(s.state)
        if s.state=="running" {
            let center=Pt(x:x+16,y:y+16)
            box(Rect(x:x+10.5,y:y+10.5,width:11,height:11),.clear,5.5,c.withAlphaComponent(0.3))
            spinner(at:center,color:c,clip:clip)
        }else{icon(name.icon,x+16,y+16,c,11.5)}
        let room=r.width-(active ? 119:85)
        let len=text(s.displayTitle,x+34,y+16.5,room-(s.pinned ? 15:0),14,ink,strong,measure:s.pinned)
        if s.pinned{icon("pin",x+47+len,y+16,quiet,9)}
        if active {
            for (i,sym) in ["square.and.arrow.up.right","ellipsis","eye.slash"].enumerated(){
                let a=Rect(x:r.maxX-27-CGFloat(i)*24,y:y+4,width:24,height:24)
                control(a,.action(p.id,s.id,sym),sym,"",11)
            }
        }else{text(age(s),r.maxX-56,y+16,39,11,quiet,false,.right)}
        var label=s.state=="unread" ? "Unread result":name.label
        let canRead=s.state=="completed" || s.state=="unread"
        let status=Rect(x:x+33,y:y+25,width:ceil((label as NSString).size(withAttributes:[.font:font(12,strong)]).width)+3,height:21)
        if canRead{hit(status,.status(p.id,s.id))}
        let toggle=canRead && active && status.contains(pointer)
        if toggle {label=s.unread ? "Mark read":"Mark unread"}
        let offset=text(label,x+34,y+35.5,120,12,toggle ? blue:strong ? c:muted,false,measure:true)
        let message=s.task.isEmpty || s.task==s.name || s.task.hasPrefix("<") ? "":s.task
        if !message.isEmpty { text("·  "+message.replacingOccurrences(of:"\n",with:" "),x+41+offset,y+35.5,r.width-56-offset,12,muted) }
    }
}

// One transient, layer-backed drag view. Keep the rest of the board still
// between changes of insertion point. Discard the surface on drop or escape.
final class CarryView:NSView {
    let picture:NSImage
    var point=Pt.zero
    private var docked=false
    private var dockClock:CADisplayLink?
    private var dockStart=Pt.zero, dockTarget=Pt.zero
    private var dockTime:CFTimeInterval=0
    var docking:Bool {dockClock != nil}

    // Only ease across the drawer boundary. Follow the pointer directly elsewhere.
    func positionProject(at origin:Pt, inside:Bool) {
        dockTarget=origin
        if inside != docked {
            docked=inside
            stopDocking()
            if let window,!NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
                dockStart=frame.origin
                dockTime=CACurrentMediaTime()
                let link=window.displayLink(target:self,selector:#selector(updateDock(_:)))
                dockClock=link
                link.add(to:.main,forMode:.common)
            }
        }
        if !docking {setFrameOrigin(origin)}
    }
    @objc private func updateDock(_ link:CADisplayLink){
        guard link===dockClock else{return}
        let t=min(1,max(0,(CACurrentMediaTime()-dockTime)/(docked ? 0.18:0.13)))
        let k=t*(2-t)
        let x=dockStart.x+(dockTarget.x-dockStart.x)*k
        let y=dockStart.y+(dockTarget.y-dockStart.y)*k
        setFrameOrigin(Pt(x:x.rounded(),y:y.rounded()))
        if t>=1 {stopDocking()}
    }
    func stopDocking(){
        dockClock?.invalidate()
        dockClock=nil
    }
    override func viewWillMove(toWindow newWindow:NSWindow?){
        if newWindow==nil {stopDocking()}
        super.viewWillMove(toWindow:newWindow)
    }
    override var isFlipped:Bool{true}
    override func hitTest(_ point:NSPoint)->NSView?{nil}
    init(_ size:NSSize,draw:(Rect)->Void){
        picture=NSImage(size:size)
        super.init(frame:Rect(origin:.zero,size:size))
        picture.lockFocusFlipped(true)
        draw(bounds)
        picture.unlockFocus()
        wantsLayer=true
        layerContentsRedrawPolicy = .onSetNeedsDisplay
    }
    required init?(coder:NSCoder){fatalError()}
    override func draw(_ dirty:Rect){
        picture.draw(in:bounds,from:.zero,operation:.sourceOver,fraction:1,respectFlipped:true,hints:nil)

    }
}
