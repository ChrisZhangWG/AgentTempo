import AppKit

enum SearchFailure:String,Error {
    case busy="A search is still running. Try again shortly."
    case key="OpenAI API key missing. Check the local settings."
    case length="Enter 2–300 characters for AI search."
    case unavailable="AI search failed. Try Messages or retry later."
}

// The library exists only for the lifetime of the sheet. No indexing or
// external query runs while typing. AI modes require a separate explicit click.
@MainActor final class SessionLibrary:NSObject,NSTableViewDataSource,NSTableViewDelegate,NSSearchFieldDelegate,NSMenuDelegate {
    weak var board:BoardCanvas?
    let project:Project?
    let model:Model
    let content=NSView(frame:Rect(x:0,y:0,width:660,height:474))
    var onBack:(()->Void)?
    private var outsideClickMonitors=[Any]()
    private var catalogTask:Task<Void,Never>?
    private var catalog=[String:MenuIndex.Row]()
    lazy var panel=NSPanel(contentRect:NSRect(x:0,y:0,width:660,height:474),styleMask:[.titled],backing:.buffered,defer:false)
    let search=NSSearchField()
    let modes=NSPopUpButton()
    let table=NSTableView()
    let status=NSTextField(labelWithString:"")
    let submit=NSButton()
    let go=NSButton(title:"Search",target:nil,action:nil)
    var request:Task<Void,Never>?
    let add=NSPopUpButton(frame:.zero,pullsDown:true)
    let restore=NSButton(title:"",target:nil,action:nil)
    private var destination:(id:String,key:String)?
    private var saved=[String:Set<String>]()
    private var origins=[String:MenuIndex.Row]()
    private var saving=false
    private var dateTask:Task<Void,Never>?
    private var cache=[String:Double]()
    // Project sheet only (project != nil). The global and menu flows keep their layout.
    static let sheetSize=NSSize(width:680,height:520)
    private lazy var colors=Design.palette(board?.theme ?? 1)
    private let scope=NSSegmentedControl()
    private let emptyView=NSView()
    private let emptyTitle=NSTextField(labelWithString:"")
    private let emptyDetail=NSTextField(wrappingLabelWithString:"")
    private let spinner=NSProgressIndicator()
    private enum Note {
        static let loadingHistory="Loading project history…"
        static let historyUnavailable="Project history unavailable"
        static let emptyHistory="No sessions in this project yet"
        static let allOnBoard="No other sessions in this project"
        static let noTitleMatch="No matching sessions in this project"
        static let noMessageMatch="No matching local messages in this project"
        static let pressSearch="Press Search to search message content"
        static let tooShort="Enter at least two characters"
        static let loadingDates="Loading dates…"
        static let searching="Searching…"
    }
    private static let formatter:DateFormatter = {
        let f=DateFormatter();f.locale=Locale(identifier:"en_US_POSIX")
        f.dateFormat="yyyy-MM-dd HH:mm";return f
    }()
    struct Entry {let id,title,context:String;var ms:Double=0}
    var rows=[Entry]()
    convenience init(_ board:BoardCanvas,_ project:Project?){
        self.init(model:board.model,board:board,project:project)
    }
    init(model:Model,board:BoardCanvas?=nil,project:Project?=nil){
        self.model=model;self.board=board;self.project=project
        super.init()
        if project != nil {content.frame=Rect(x:0,y:0,width:Self.sheetSize.width,height:Self.sheetSize.height)}
        if let board {
            panel.title=project?.name ?? "Search sessions"
            panel.appearance=board.window?.appearance
            panel.isReleasedWhenClosed=false
            if project != nil {panel.setContentSize(Self.sheetSize)}
            panel.contentView=content
        } else {
            let filter=QuickFind(model.query)
            search.stringValue=filter.activity == nil ? model.query:filter.terms.joined(separator:" ")
        }
        func place(_ v:NSView,_ x:CGFloat,_ y:CGFloat,_ w:CGFloat,_ h:CGFloat){
            v.frame=Rect(x:x,y:y,width:w,height:h);content.addSubview(v)
        }
        search.placeholderString=project==nil ? "Find a session":"Search this project";search.delegate=self
        search.target=self;search.action=#selector(runSearch);search.sendsSearchStringImmediately=false
        search.sendsWholeSearchString=true
        modes.addItems(withTitles:project==nil ? ["Titles","Messages","AI Fast · API","AI Deep · API"]:["Titles","Messages"])
        modes.target=self;modes.action=#selector(modeChanged)
        go.target=self;go.action=#selector(runSearch)
        let scroll=NSScrollView();scroll.hasVerticalScroller=true;scroll.borderType = .noBorder
        let col=NSTableColumn(identifier:.init("session"));col.width=600
        table.addTableColumn(col);table.headerView=nil
        table.dataSource=self;table.delegate=self;table.target=self;table.doubleAction=#selector(open)
        let contextMenu=NSMenu()
        contextMenu.delegate=self
        table.menu=contextMenu
        scroll.documentView=table
        if project != nil {buildProjectSheet(scroll)} else {
            place(search,18,426,340,22)
            place(modes,365,422,170,30)
            place(go,539,421,104,32)
            table.rowHeight=47;table.style = .inset
            place(scroll,12,66,636,345)
            status.font=Design.font(12);status.textColor = .secondaryLabelColor;status.lineBreakMode = .byWordWrapping;status.maximumNumberOfLines=2
            place(status,21,17,185,33)
            add.addItem(withTitle:"Add to project")
            add.menu?.delegate=self
            place(add,212,17,161,32)
            restore.target=self;restore.action=#selector(restoreOriginal)
            restore.bezelStyle = .rounded;restore.cell?.lineBreakMode = .byTruncatingTail
            restore.isHidden=true
            place(restore,202,17,144,32)
            let close=NSButton(title:board==nil ? "Back":"Close",target:self,action:#selector(dismiss))
            close.keyEquivalent="\u{1b}";place(close,378,17,100,32)
            submit.title="Open in Codex"
            submit.target=self;submit.action=#selector(confirm);submit.bezelStyle = .rounded
            place(submit,482,17,160,32)
        }
        if let project {
            let prefix="codex-project-"
            let indexID=project.id.hasPrefix(prefix) ? String(project.id.dropFirst(prefix.count)):project.id
            var url=URLComponents()
            url.queryItems=[URLQueryItem(name:"projectId",value:indexID)]
            if let query=url.percentEncodedQuery {
                let api=model.api
                catalogTask=Task { [weak self] in
                    let index=try? await api.decode("codex-project-sessions?"+query,as:MenuIndex.self)
                    guard let self,!Task.isCancelled else{return}
                    catalog=index?.rows ?? [:]
                    catalogTask=nil
                    if modes.indexOfSelectedItem==0 || search.stringValue.isEmpty {local()}
                    if index==nil,rows.isEmpty,search.stringValue.isEmpty {display([],Note.historyUnavailable)}
                }
            }
        }
        local()
    }
    func stop(){
        request?.cancel();dateTask?.cancel();catalogTask?.cancel()
        outsideClickMonitors.forEach(NSEvent.removeMonitor)
        outsideClickMonitors.removeAll()
        onBack=nil
    }
    func start(_ window:NSWindow){
        window.beginSheet(panel){[weak self] _ in
            self?.stop()
            self?.board?.library=nil
        }
        panel.makeFirstResponder(search)
        if project != nil {
            let buttons:NSEvent.EventTypeMask=[.leftMouseDown,.rightMouseDown,.otherMouseDown]
            if let monitor=NSEvent.addLocalMonitorForEvents(matching:buttons,handler:{[weak self] event in
                guard let self,let parent=panel.sheetParent,event.window !== panel else{return event}
                dismiss()
                return event.window === parent ? nil:event
            }) {outsideClickMonitors.append(monitor)}
            if let monitor=NSEvent.addGlobalMonitorForEvents(matching:buttons,handler:{[weak self] _ in
                guard let self,panel.sheetParent != nil,!panel.frame.contains(NSEvent.mouseLocation) else{return}
                dismiss()
            }) {outsideClickMonitors.append(monitor)}
        }
    }
    func numberOfRows(in tableView:NSTableView)->Int {rows.count}
    func tableView(_ tableView:NSTableView,viewFor column:NSTableColumn?,row:Int)->NSView?{
        let item=rows[row]
        if project != nil {return projectCell(item,width:column?.width ?? tableView.bounds.width)}
        let cell=NSTableCellView(frame:Rect(x:0,y:0,width:596,height:47))
        for (i,text) in [item.title,item.context].enumerated(){
            let label=NSTextField(labelWithString:text)
            if modes.indexOfSelectedItem==0 && !query.isEmpty {
                label.attributedStringValue=marked(text,Design.font(i==0 ? 13:12,i==0),i==0 ? .labelColor:.secondaryLabelColor)
            }
            label.frame=Rect(x:8,y:i==0 ? 23:3,width:i==0 ? 450:578,height:19)
            label.font=Design.font(i==0 ? 13:12,i==0)
            label.textColor=i==0 ? .labelColor:.secondaryLabelColor
            label.lineBreakMode = .byTruncatingTail
            cell.addSubview(label)
        }
        let date=NSTextField(labelWithString:item.ms>0 ? Self.formatter.string(from:Date(timeIntervalSince1970:item.ms/1000)):"—")
        date.font=Design.font(11)
        date.textColor = .secondaryLabelColor;date.alignment = .right
        date.frame=Rect(x:463,y:23,width:123,height:18)
        date.toolTip=item.ms>0 ? "Last message":"Last message date unavailable"
        cell.addSubview(date)
        cell.toolTip=item.title+"\n"+item.context
        return cell
    }
    func tableView(_ tableView:NSTableView,rowViewForRow row:Int)->NSTableRowView?{
        guard project != nil else{return nil}
        let view=LibraryRowView();view.colors=colors;return view
    }
    func set(_ entries:[Entry],_ message:String?=nil){
        dateTask?.cancel()
        let index=model.index
        var pending=Set<String>()
        for entry in entries {
            if let ms=[index?.rows[entry.id]?.latestMessageAt,catalog[entry.id]?.latestMessageAt].compactMap({$0}).max(),ms>0 {cache[entry.id]=ms}
            else if cache[entry.id]==nil && (index?.rows[entry.id]?.hostId ?? catalog[entry.id]?.hostId)==nil {pending.insert(entry.id)}
        }
        if pending.isEmpty {display(entries,message);return}
        display([],Note.loadingDates)
        let ids=pending
        dateTask=Task { [weak self] in
            let worker=Task.detached {SessionHistory.dates(ids)}
            let dates=await withTaskCancellationHandler(operation:{await worker.value},onCancel:{worker.cancel()})
            guard !Task.isCancelled,let self else{return}
            for id in ids {cache[id]=dates[id] ?? 0}
            display(entries,message)
        }
    }
    private func display(_ entries:[Entry],_ message:String?){
        rows=entries.map{item in
            var entry=item;entry.ms=cache[item.id] ?? 0;return entry
        }.sorted{$0.ms == $1.ms ? $0.id < $1.id : $0.ms > $1.ms}
        table.reloadData();table.deselectAll(nil)
        if !entries.isEmpty {table.selectRowIndexes([0],byExtendingSelection:false);table.scrollRowToVisible(0)}
        submit.isEnabled = !entries.isEmpty && !saving
        add.isEnabled=submit.isEnabled
        status.toolTip=message
        status.stringValue=message ?? (entries.count==1 ? "1 session":"\(entries.count) sessions")
        if project != nil {updateProjectChrome(message)}
    }
    private func projectRows(_ project:Project)->[MenuIndex.Row] {
        let state=model.snapshot
        let key=project.id
        let root=state?.workstreams.projectRoots?[key]
        let explicit=Set(project.sessions.map(\.id)
            + (state?.overview.selectedThreads?[key] ?? [])
            + (state?.overview.dismissedThreads?[key] ?? []))
        let timeline=Set((state?.timeline?.tasks ?? []).filter{$0.workstreamId==key}.flatMap{$0.sessionIds ?? []})
        var rows=catalog.filter { id,_ in
            guard let owner=state?.memberships?.primaryAssignments?[id] else{return true}
            return owner==key || explicit.contains(id) || timeline.contains(id) || state?.memberships?.manual?[id]?.contains(key)==true
        }
        for (id,row) in model.index?.rows ?? [:] {
            let catalogOwner=row.projectId.flatMap { id in
                model.projects.first{$0.id==id || $0.id=="codex-project-"+id}?.id
            }
            let rootMatch:Bool
            if catalogOwner==nil,let root,let cwd=row.cwd,!root.isEmpty {
                let roots=state?.workstreams.projectRoots ?? [:]
                let matching=roots.filter { _,path in
                    !path.isEmpty && (cwd==path || cwd.hasPrefix(path.hasSuffix("/") ? path:path+"/"))
                }
                rootMatch=matching[key]==root && matching.allSatisfy{$0.key==key || $0.value.count<root.count}
            } else {rootMatch=false}
            let linked=explicit.contains(id) || timeline.contains(id) || state?.memberships?.manual?[id]?.contains(key)==true
            if linked || state?.memberships?.primaryAssignments?[id]==key ||
                (state?.memberships?.primaryAssignments?[id]==nil && (catalogOwner==key || rootMatch || rows[id] != nil)) {
                rows[id]=row
            } else {
                rows.removeValue(forKey:id)
            }
        }
        return Array(rows.values)
    }
    func local(){
        let q=search.stringValue.trimmingCharacters(in:.whitespacesAndNewlines)
        let candidates=project.map(projectRows) ?? Array(model.index?.rows.values ?? [:].values)
        let shown=Set(project.flatMap{p in model.projects.first{$0.id==p.id}}
            .flatMap{$0.deck ? nil:$0.sessions.map(\.id)} ?? [])
        let filtered=candidates.filter { row in
            if q.isEmpty {return !shown.contains(row.id)}
            return row.id.localizedCaseInsensitiveContains(q) || (row.name ?? "").localizedCaseInsensitiveContains(q) || (row.currentTask ?? "").localizedCaseInsensitiveContains(q)
        }
        let entries=filtered.map{Entry(id:$0.id,title:$0.name ?? "Untitled session",context:$0.currentTask ?? "")}
        var message:String?
        if project != nil && entries.isEmpty {
            message=catalogTask != nil ? Note.loadingHistory
                : !q.isEmpty ? Note.noTitleMatch
                : candidates.isEmpty ? Note.emptyHistory:Note.allOnBoard
        }
        set(entries,message)
    }
    func controlTextDidChange(_ notification:Notification){modeChanged()}
    @objc func modeChanged(){
        request?.cancel();request=nil;go.isEnabled=true
        if modes.indexOfSelectedItem==0 || (project != nil && search.stringValue.isEmpty) {local()}
        else {set([],modes.indexOfSelectedItem>1 ? "Search uses the OpenAI API":Note.pressSearch)}
    }
    @objc func runSearch(){
        guard go.isEnabled else{return}
        let api=model.api
        let mode=modes.indexOfSelectedItem
        if mode==0 {local();return}
        let q=search.stringValue.trimmingCharacters(in:.whitespacesAndNewlines)
        guard q.count>=2 else{set([],Note.tooShort);return}
        if mode>1 && q.utf16.count>300 {set([],SearchFailure.length.rawValue);return}
        go.isEnabled=false
        set([],Note.searching)
        request=Task{[weak self] in
            defer {if !Task.isCancelled {self?.go.isEnabled=true;self?.request=nil}}
            do {
                if let self,let project {
                    let candidates=projectRows(project).filter{$0.hostId==nil}
                    let ids=Set(candidates.map(\.id))
                    let worker=Task.detached {SessionHistory.matchingMessages(q,ids)}
                    let matches=await withTaskCancellationHandler(operation:{await worker.value},onCancel:{worker.cancel()})
                    try Task.checkCancellation()
                    set(candidates.compactMap { row in
                        matches[row.id].map{Entry(id:row.id,title:row.name ?? "Untitled session",context:$0)}
                    },matches.isEmpty ? Note.noMessageMatch:nil)
                } else {
                    let data=try await api.search(q,mode)
                    try Task.checkCancellation()
                    self?.presentResults(data)
                }
            } catch {
                guard !Task.isCancelled else{return}
                let message=(error as? SearchFailure)?.rawValue ??
                    ((error as? URLError)?.code == .timedOut ? "Search timed out. Try a shorter query.":"Couldn’t search. Try again.")
                self?.set([],message)
            }
        }
    }
    func presentResults(_ data:Object){
        let items=(data["results"] as? [Object] ?? []).compactMap{r -> Entry? in
            guard let id=r["id"] as? String else{return nil}
            let title=(r["title"] ?? r["sessionTitle"]) as? String ?? "Untitled session"
            let text=(r["snippet"] ?? r["summary"]) as? String ?? ""
            return Entry(id:id,title:title,context:text)
        }
        guard data["searchedBy"] as? String=="local",let reason=data["fallbackReason"] as? String else {
            set(items);return
        }
        // Keep subsequent searches local until the user explicitly selects an AI mode again.
        modes.selectItem(at:1)
        let label:String
        switch reason {
        case "quota":label="API quota exhausted"
        case "network":label="Network error"
        case "rate":label="API rate limited"
        case "auth":label="Invalid API key"
        default:label="AI unavailable"
        }
        set(items,"\(label) · \(items.count) local")
    }
    // MARK: Project sheet

    private var query:String {search.stringValue.trimmingCharacters(in:.whitespacesAndNewlines)}
    private static let pad:CGFloat=20

    private func buildProjectSheet(_ scroll:NSScrollView){
        guard let project else{return}
        let c=colors,W=Self.sheetSize.width,H=Self.sheetSize.height,pad=Self.pad
        func place(_ v:NSView,_ x:CGFloat,_ y:CGFloat,_ w:CGFloat,_ h:CGFloat){
            v.frame=Rect(x:x,y:y,width:w,height:h);content.addSubview(v)
        }
        func rule(_ y:CGFloat){
            let line=NSView();line.wantsLayer=true;line.layer?.backgroundColor=c.line.cgColor
            place(line,0,y,W,1)
        }
        content.wantsLayer=true
        content.layer?.backgroundColor=c.surface.cgColor

        // Header: project mark and name.
        let mark=NSView();mark.wantsLayer=true
        mark.layer?.backgroundColor=c.pressed.cgColor;mark.layer?.cornerRadius=7
        place(mark,pad,H-pad-28,28,28)
        let device = NSImageView(frame:Rect(x:4,y:4,width:20,height:20))
        device.image = project.device.logo
        device.contentTintColor = project.device.remote && !project.device.offline ? .systemBlue : c.body
        device.toolTip = project.device.hint
        mark.addSubview(device)
        let title=NSTextField(labelWithString:project.name)
        title.font=Design.font(17,true);title.textColor=c.text;title.lineBreakMode = .byTruncatingTail
        title.toolTip=project.name + " · " + project.device.hint
        place(title,pad+40,H-pad-26,W-pad*2-40,24)

        // Search: the field takes the row; Titles | Messages sits beside it.
        search.controlSize = .large;search.font=Design.font(14)
        search.setAccessibilityLabel("Search \(project.name)")
        scope.font=Design.font(13);scope.segmentCount=2;scope.trackingMode = .selectOne
        for (i,label) in ["Titles","Messages"].enumerated(){scope.setLabel(label,forSegment:i);scope.setWidth(84,forSegment:i)}
        scope.setToolTip("Filter titles and latest previews as you type",forSegment:0)
        scope.setToolTip("Search message text on this Mac. Press Return to run.",forSegment:1)
        scope.selectedSegment=0;scope.controlSize = .large;scope.font=Design.font(13)
        scope.target=self;scope.action=#selector(scopeChanged)
        place(scope,W-pad-174,H-101,174,30)
        go.controlSize = .large;go.bezelStyle = .rounded;go.font=Design.font(13)
        place(go,W-pad-174-8-80,H-97,80,32)
        place(search,pad,H-96,0,30)
        layoutSearchRow()
        rule(H-110)

        // Results get the middle of the sheet.
        scroll.drawsBackground=false;scroll.autohidesScrollers=true
        scroll.automaticallyAdjustsContentInsets=false
        scroll.contentInsets=NSEdgeInsets(top:6,left:0,bottom:6,right:0)
        table.style = .plain;table.rowHeight=58;table.intercellSpacing=NSSize(width:0,height:0)
        table.backgroundColor = .clear;table.gridStyleMask=[]
        table.columnAutoresizingStyle = .uniformColumnAutoresizingStyle
        table.tableColumns.first?.resizingMask = .autoresizingMask
        table.tableColumns.first?.width=W
        table.setAccessibilityLabel("Chats in \(project.name)")
        place(scroll,0,61,W,H-110-61)

        // Loading, empty history and no matches each get their own message here.
        spinner.style = .spinning;spinner.controlSize = .small;spinner.isDisplayedWhenStopped=false
        emptyTitle.font=Design.font(14,true);emptyTitle.textColor=c.text;emptyTitle.alignment = .center
        emptyTitle.lineBreakMode = .byTruncatingMiddle
        emptyDetail.font=Design.font(12.5);emptyDetail.textColor=c.muted;emptyDetail.alignment = .center
        emptyDetail.maximumNumberOfLines=2
        for v in [spinner,emptyTitle,emptyDetail] as [NSView] {emptyView.addSubview(v)}
        emptyView.isHidden=true
        place(emptyView,60,170,W-120,160)

        // Footer: count on the left, Close and Add to board on the right.
        rule(60)
        status.font=Design.font(12);status.textColor=c.muted;status.lineBreakMode = .byTruncatingTail
        status.maximumNumberOfLines=1
        place(status,pad,21,W-pad*2-140-8-84-16,18)
        let close=NSButton(title:"Close",target:self,action:#selector(dismiss))
        close.keyEquivalent="\u{1b}";close.bezelStyle = .rounded;close.font=Design.font(13)
        place(close,W-pad-140-8-84,14,84,32)
        submit.title="Add to board";submit.target=self;submit.action=#selector(confirm)
        submit.bezelStyle = .rounded;submit.font=Design.font(13,true);submit.bezelColor = .controlAccentColor
        submit.toolTip="Add the selected chat to the \(project.name) card"
        place(submit,W-pad-140,14,140,32)
    }

    private func layoutSearchRow(){
        guard let project else{return}
        if scope.selectedSegment != modes.indexOfSelectedItem {scope.selectedSegment=max(0,modes.indexOfSelectedItem)}
        let messages=modes.indexOfSelectedItem==1
        let right=messages ? go.frame.minX:scope.frame.minX
        search.frame.size.width=right-10-Self.pad
        go.isHidden = !messages
        search.placeholderString=messages ? "Search messages in \(project.name)":"Filter \(project.name) by title"
    }
    @objc private func scopeChanged(){
        modes.selectItem(at:scope.selectedSegment)
        layoutSearchRow()
        modeChanged()
        panel.makeFirstResponder(search)
    }

    private func projectCell(_ item:Entry,width:CGFloat)->NSView{
        let c=colors,h:CGFloat=58,inset:CGFloat=26,dateWidth:CGFloat=92
        let cell=NSTableCellView(frame:Rect(x:0,y:0,width:width,height:h))
        let onBoard=isOnBoard(item.id)
        let tagWidth:CGFloat=onBoard ? 64:0
        let title=NSTextField(labelWithString:"")
        title.attributedStringValue=marked(item.title,Design.font(14.5,true),c.text)
        title.frame=Rect(x:inset,y:30,width:width-inset*2-dateWidth-tagWidth-12,height:19)
        title.autoresizingMask=[.width]
        title.toolTip=item.title
        cell.addSubview(title)
        if onBoard {
            let tag=NSTextField(labelWithString:"On board")
            tag.font=Design.font(11);tag.textColor=c.faint;tag.alignment = .right
            tag.frame=Rect(x:width-inset-dateWidth-tagWidth,y:31,width:tagWidth,height:16)
            tag.autoresizingMask=[.minXMargin]
            cell.addSubview(tag)
        }
        let date=NSTextField(labelWithString:Self.when(item.ms))
        date.font=Design.font(11.5)
        date.textColor=item.ms>0 ? c.muted:c.faint;date.alignment = .right
        date.frame=Rect(x:width-inset-dateWidth,y:31,width:dateWidth,height:16)
        date.autoresizingMask=[.minXMargin]
        date.toolTip=item.ms>0 ? "Last message · "+Self.formatter.string(from:Date(timeIntervalSince1970:item.ms/1000)):"Last message date unavailable"
        cell.addSubview(date)
        let text=item.context.split(whereSeparator:\.isNewline)
            .map{$0.trimmingCharacters(in:.whitespaces)}.filter{!$0.isEmpty}.joined(separator:" ")
        let preview=NSTextField(labelWithString:"")
        preview.attributedStringValue=text.isEmpty
            ? marked("No preview",Design.font(12),c.faint,highlight:false)
            : marked(text,Design.font(12.5),c.body)
        preview.frame=Rect(x:inset,y:12,width:width-inset*2,height:17)
        preview.autoresizingMask=[.width]
        preview.toolTip=text
        cell.addSubview(preview)
        cell.toolTip=text.isEmpty ? item.title:item.title+"\n"+text
        let spoken:[String?]=[item.title,onBoard ? "on board":nil,Self.when(item.ms),text]
        cell.setAccessibilityLabel(spoken.compactMap{$0}.joined(separator:", "))
        return cell
    }

    // Single line, tail-truncated, with the current query tinted.
    private func marked(_ text:String,_ font:NSFont,_ color:NSColor,highlight:Bool=true)->NSAttributedString{
        let style=NSMutableParagraphStyle();style.lineBreakMode = .byTruncatingTail
        let result=NSMutableAttributedString(string:text,attributes:[.font:font,.foregroundColor:color,.paragraphStyle:style])
        let q=query
        guard highlight,!q.isEmpty else{return result}
        let source=text as NSString
        var range=source.range(of:q,options:[.caseInsensitive,.diacriticInsensitive])
        while range.location != NSNotFound && range.length>0 {
            result.addAttribute(.backgroundColor,value:colors.accent.withAlphaComponent(0.18),range:range)
            let next=range.location+range.length
            range=source.range(of:q,options:[.caseInsensitive,.diacriticInsensitive],range:NSRange(location:next,length:source.length-next))
        }
        return result
    }

    private func isOnBoard(_ id:String)->Bool {
        guard let project else{return false}
        let live=model.projects.first{$0.id==project.id} ?? project
        return live.sessions.contains{$0.id==id} || saved[id]?.contains(project.id)==true
    }

    private func updateSubmit(){
        guard project != nil else{return}
        let onBoard=rows.indices.contains(table.selectedRow) && isOnBoard(rows[table.selectedRow].id)
        submit.title=onBoard ? "On board":"Add to board"
        submit.isEnabled = !rows.isEmpty && !saving && !onBoard
    }

    private func updateProjectChrome(_ message:String?){
        guard let project else{return}
        layoutSearchRow()
        updateSubmit()
        guard rows.isEmpty else {
            emptyView.isHidden=true;spinner.stopAnimation(nil)
            if message==nil {
                let n=rows.count,chats=n==1 ? "1 chat":"\(n) chats"
                status.stringValue=query.isEmpty ? chats+" not on the board · newest first"
                    : modes.indexOfSelectedItem==1 ? chats+" with matching messages"
                    : (n==1 ? "1 chat matches":"\(n) chats match")+" · includes chats on the board"
            }
            return
        }
        let state=emptyState(message ?? "",project.name)
        status.stringValue=""
        emptyTitle.stringValue=state.title
        emptyDetail.stringValue=state.detail ?? ""
        let w=emptyView.bounds.width
        if state.busy {spinner.startAnimation(nil)} else {spinner.stopAnimation(nil)}
        spinner.frame=Rect(x:(w-16)/2,y:118,width:16,height:16)
        emptyTitle.frame=Rect(x:0,y:state.busy ? 88:100,width:w,height:20)
        emptyDetail.frame=Rect(x:0,y:state.busy ? 46:58,width:w,height:36)
        emptyView.isHidden=false
    }

    private func emptyState(_ message:String,_ name:String)->(title:String,detail:String?,busy:Bool){
        let q=query
        switch message {
        case Note.loadingHistory,Note.loadingDates: return ("Loading chats…",nil,true)
        case Note.searching: return ("Searching messages…",nil,true)
        case Note.emptyHistory: return ("No chats in \(name) yet","Chats from this project will be listed here.",false)
        case Note.allOnBoard: return ("Every chat is on the board","Type to search chats already on the \(name) card too.",false)
        case Note.noTitleMatch: return ("No titles match “\(q)”","Switch to Messages to search inside chats.",false)
        case Note.noMessageMatch: return ("No messages match “\(q)”","Only messages indexed on this Mac are searched.",false)
        case Note.pressSearch: return ("Search message text","Press Return to search chats in \(name).",false)
        case Note.tooShort: return ("Type at least two characters","Then press Return to search messages.",false)
        case Note.historyUnavailable: return ("Couldn’t load project history","Close this sheet and try again.",false)
        default: return (message.isEmpty ? "Nothing to show":message,nil,false)
        }
    }

    // Up and Down move the selection while typing stays in the search field.
    func control(_ control:NSControl,textView:NSTextView,doCommandBy selector:Selector)->Bool {
        guard control===search,!rows.isEmpty else{return false}
        let step:Int
        switch selector {
        case #selector(NSResponder.insertNewline(_:)) where modes.indexOfSelectedItem==0 && project==nil:
            open();return true
        case #selector(NSResponder.moveDown(_:)): step=1
        case #selector(NSResponder.moveUp(_:)): step = -1
        default: return false
        }
        let next=max(0,min(rows.count-1,(table.selectedRow<0 ? -1:table.selectedRow)+step))
        table.selectRowIndexes([next],byExtendingSelection:false);table.scrollRowToVisible(next)
        return true
    }

    private static let clock:DateFormatter={let f=DateFormatter();f.locale=Locale(identifier:"en_US_POSIX");f.dateFormat="HH:mm";return f}()
    private static let weekday:DateFormatter={let f=DateFormatter();f.locale=Locale(identifier:"en_US_POSIX");f.dateFormat="EEE";return f}()
    private static let dayMonth:DateFormatter={let f=DateFormatter();f.locale=Locale(identifier:"en_US_POSIX");f.dateFormat="d MMM";return f}()
    private static let fullDay:DateFormatter={let f=DateFormatter();f.locale=Locale(identifier:"en_US_POSIX");f.dateFormat="d MMM yyyy";return f}()
    /// Short, scannable last-message time: 14:32 · Yesterday · Tue · 3 Dec · 3 Dec 2025.
    static func when(_ ms:Double)->String {
        guard ms>0 else{return "—"}
        let date=Date(timeIntervalSince1970:ms/1000),now=Date(),calendar=Calendar.current
        if calendar.isDateInToday(date) {return clock.string(from:date)}
        if calendar.isDateInYesterday(date) {return "Yesterday"}
        let days=calendar.dateComponents([.day],from:calendar.startOfDay(for:date),to:calendar.startOfDay(for:now)).day ?? 0
        if days>1 && days<7 {return weekday.string(from:date)}
        return calendar.isDate(date,equalTo:now,toGranularity:.year) ? dayMonth.string(from:date):fullDay.string(from:date)
    }

    @objc func dismiss(){
        if let onBack {onBack()} else if board != nil {panel.sheetParent?.endSheet(panel)}
    }
    @objc func open(){
        guard rows.indices.contains(table.selectedRow) else{return}
        let id=rows[table.selectedRow].id
        if let s=model.projects.lazy.compactMap({$0.sessions.first{$0.id==id}}).first {model.open(s)}
        else if let url=threadURL(id) {
            guard model.openChat(url) else{status.stringValue="Couldn’t open Codex";return}
            if onBack != nil {model.onOpen()}
        }
    }
    func tableViewSelectionDidChange(_ notification:Notification){updateDestination();updateSubmit()}

    // A deliberate AT move wins over the original working directory. Never
    // use the search rank, project title or most recent project as a guess.
    private func original(_ id:String)->Project? {
        guard let state=model.snapshot else{return nil}
        let projects=model.projects
        if let key=state.memberships?.primaryAssignments?[id] {
            return projects.first{$0.id==key}
        }
        var links=Set(state.memberships?.manual?[id] ?? [])
        for task in state.timeline?.tasks ?? [] where task.sessionIds?.contains(id)==true {
            if let key=task.workstreamId {links.insert(key)}
        }
        for (key,ids) in state.overview.selectedThreads ?? [:] where ids.contains(id) {links.insert(key)}
        if !links.isEmpty {return links.count==1 ? projects.first{links.contains($0.id)}:nil}
        let live=model.index?.rows[id]
        if live?.hostId==nil && live?.cwd==nil && live?.projectId==nil && origins[id]==nil {
            origins[id]=SessionHistory.origin(id)
        }
        let projectID=live?.projectId ?? origins[id]?.projectId
        let cwd=live?.cwd ?? origins[id]?.cwd
        let candidates=projects.filter{p in
            if let projectID,!projectID.isEmpty,p.id=="codex-project-"+projectID {return true}
            guard let root=state.workstreams.projectRoots?[p.id],!root.isEmpty,let cwd else{return false}
            return root==cwd
        }
        if !candidates.isEmpty {return candidates.count==1 ? candidates.first:nil}
        let dismissed=projects.filter{state.overview.dismissedThreads?[$0.id]?.contains(id)==true}
        return dismissed.count==1 ? dismissed.first:nil
    }

    private func updateDestination(){
        guard project==nil else{return}
        destination=nil
        restore.isHidden=true
        add.frame=Rect(x:212,y:17,width:161,height:32)
        add.item(at:0)?.title="Add to project"
        add.toolTip="Choose a project"
        guard rows.indices.contains(table.selectedRow) else{return}
        let id=rows[table.selectedRow].id
        submit.title = model.index?.rows[id]?.state == "chatgpt" ? "Open in ChatGPT" : "Open in Codex"
        guard let target=original(id) else{return}
        destination=(id,target.id)
        let present=target.sessions.contains{$0.id==id} || saved[id]?.contains(target.id)==true
        restore.title=(present ? "In ":"Add to ")+target.name
        restore.toolTip=restore.title+(target.deck ? " · On Deck":"")
        restore.isEnabled = !saving && !present
        restore.isHidden=false
        add.item(at:0)?.title=""
        add.frame=Rect(x:346,y:17,width:29,height:32)
        add.setAccessibilityLabel("Choose another project")
    }
    @objc func restoreOriginal(){
        guard let destination,rows.indices.contains(table.selectedRow),
              rows[table.selectedRow].id==destination.id,
              original(destination.id)?.id==destination.key else{updateDestination();return}
        attach(destination.key)
    }

    private func threadURL(_ id:String)->URL? {
        if let session=model.projects.lazy.compactMap({$0.sessions.first{$0.id==id}}).first {return session.link}
        if (model.index?.rows[id] ?? catalog[id])?.state == "chatgpt" { return Session.chatLink(id) }
        guard UUID(uuidString:id) != nil,var url=URLComponents(string:"codex://threads/"+id) else{return nil}
        if let host=model.index?.rows[id]?.hostId ?? catalog[id]?.hostId {
            url.queryItems=[URLQueryItem(name:"hostId",value:host)]
        }
        return url.url
    }
    @objc private func copyResult(_ sender:NSMenuItem) {
        guard let value=sender.representedObject as? String else{return}
        SessionRow.copyID(value,to:.general)
    }
    func menuNeedsUpdate(_ menu:NSMenu){
        if menu === table.menu {
            menu.removeAllItems()
            guard rows.indices.contains(table.clickedRow) else{return}
            // Capture the clicked record, independent of selection and later reloads.
            let row=rows[table.clickedRow]
            for (label,value) in [("Copy ID",row.id),("Copy session link",threadURL(row.id)?.absoluteString),("Copy title",row.title)] {
                guard let value else{continue}
                let item=menu.addItem(withTitle:label,action:#selector(copyResult(_:)),keyEquivalent:"")
                item.target=self;item.representedObject=value
            }
            return
        }
        guard menu===add.menu else{return}
        while menu.items.count>1 {menu.removeItem(at:1)}
        menu.autoenablesItems=false
        guard rows.indices.contains(table.selectedRow) else{return}
        let id=rows[table.selectedRow].id
        for deck in [false,true] {
            let list=model.projects.filter{$0.deck==deck}
            guard !list.isEmpty else{continue}
            let header=NSMenuItem.sectionHeader(title:deck ? "On Deck":"Focus")
            menu.addItem(header)
            for p in list {
                let item=menu.addItem(withTitle:p.name,action:#selector(choose(_:)),keyEquivalent:"")
                item.representedObject=p.id;item.target=self
                if p.sessions.contains(where:{$0.id==id}) || saved[id]?.contains(p.id)==true {item.state = .on;item.isEnabled=false}
            }
        }
    }
    @objc func choose(_ item:NSMenuItem){
        guard let key=item.representedObject as? String else{return}
        attach(key)
    }
    @objc func confirm(){
        guard let project else{open();return}
        attach(project.id)
    }
    private func attach(_ key:String){
        guard !saving,rows.indices.contains(table.selectedRow),
              let target=model.projects.first(where:{$0.id==key}) else{return}
        let id=rows[table.selectedRow].id
        guard saved[id]?.contains(key) != true,!target.sessions.contains(where:{$0.id==id}) else{status.stringValue="Already added";return}
        saving=true;submit.isEnabled=false;add.isEnabled=false;restore.isEnabled=false
        status.stringValue="Adding…"
        Task {
            defer {saving=false;submit.isEnabled = !rows.isEmpty;add.isEnabled=submit.isEnabled;updateDestination();updateSubmit()}
            if model.index?.rows[id]==nil && catalog[id]==nil {
                let available=await Task.detached{SessionHistory.stored([id])[id] != nil}.value
                guard available else{status.stringValue="Session unavailable";return}
            }
            do {
                try await model.api.change(.attach(key,id), registering: model.projects.first { $0.id == key })
                saved[id,default:[]].insert(key)
                model.refresh()
                if onBack != nil {
                    status.stringValue="Added to "+target.name
                    status.toolTip=status.stringValue
                }else if let board,panel.sheetParent != nil {
                    dismiss()
                    if project==nil {board.locate(key)}
                    board.toast("Added to "+target.name)
                }
            }catch{status.stringValue="Couldn’t add. Try again."}
        }
    }
}
// Project sheet rows: a soft accent fill for the
// selection and a ring when the list itself has keyboard focus.
private final class LibraryRowView:NSTableRowView {
    var colors:Design.Palette?
    override var interiorBackgroundStyle:NSView.BackgroundStyle {.normal}
    override func drawSelection(in dirtyRect:NSRect){
        guard let colors else{super.drawSelection(in:dirtyRect);return}
        let rect=bounds.insetBy(dx:12,dy:2)
        colors.accent.withAlphaComponent(isEmphasized ? 0.16:0.10).setFill()
        NSBezierPath(roundedRect:rect,xRadius:8,yRadius:8).fill()
        guard isEmphasized else{return}
        let ring=NSBezierPath(roundedRect:rect.insetBy(dx:0.75,dy:0.75),xRadius:7.25,yRadius:7.25)
        ring.lineWidth=1.5;colors.accent.withAlphaComponent(0.6).setStroke();ring.stroke()
    }
}
extension BoardCanvas {
    func browse(_ project:Project?=nil){
        guard library==nil,let window else{return}
        let initial=searching && project==nil ? filter.terms.joined(separator:" "):""
        if searching {toggleFind(false)}
        library=SessionLibrary(self,project)
        if !initial.isEmpty {library?.search.stringValue=initial;library?.local()}
        library?.start(window)
    }
}
