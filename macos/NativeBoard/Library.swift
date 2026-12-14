import AppKit

// The library exists only for the lifetime of the sheet. No indexing or
// external query runs while typing. AI modes require a separate explicit click.
@MainActor final class SessionLibrary:NSObject,NSTableViewDataSource,NSTableViewDelegate,NSSearchFieldDelegate {
    weak var board:BoardCanvas?
    let project:Project?
    let panel=NSPanel(contentRect:NSRect(x:0,y:0,width:660,height:474),styleMask:[.titled],backing:.buffered,defer:false)
    let search=NSSearchField()
    let modes=NSPopUpButton()
    let table=NSTableView()
    let status=NSTextField(labelWithString:"")
    let submit=NSButton()
    var request:Task<Void,Never>?
    struct Entry {let id,title,context:String}
    var rows=[Entry]()
    init(_ board:BoardCanvas,_ project:Project?){
        self.board=board;self.project=project
        super.init()
        panel.title=project?.name ?? "Search sessions"
        panel.appearance=board.window?.appearance
        panel.isReleasedWhenClosed=false
        let content=panel.contentView!
        func place(_ v:NSView,_ x:CGFloat,_ y:CGFloat,_ w:CGFloat,_ h:CGFloat){
            v.frame=Rect(x:x,y:y,width:w,height:h);content.addSubview(v)
        }
        search.placeholderString="Find a session";search.delegate=self
        search.target=self;search.action=#selector(runSearch);search.sendsSearchStringImmediately=false
        search.sendsWholeSearchString=true
        place(search,18,422,340,30)
        modes.addItems(withTitles:["Titles","Messages","AI Fast · API","AI Deep · API"])
        modes.target=self;modes.action=#selector(modeChanged)
        place(modes,365,422,170,30)
        let go=NSButton(title:"Search",target:self,action:#selector(runSearch))
        place(go,539,421,104,32)
        let scroll=NSScrollView();scroll.hasVerticalScroller=true;scroll.borderType = .noBorder
        let col=NSTableColumn(identifier:.init("session"));col.width=600
        table.addTableColumn(col);table.headerView=nil;table.rowHeight=47;table.style = .inset
        table.dataSource=self;table.delegate=self;table.target=self;table.doubleAction=#selector(open)
        scroll.documentView=table;place(scroll,12,66,636,345)
        status.font=Design.font(12);status.textColor = .secondaryLabelColor;status.lineBreakMode = .byTruncatingTail
        place(status,21,23,350,22)
        let close=NSButton(title:"Close",target:self,action:#selector(dismiss))
        close.keyEquivalent="\u{1b}";place(close,378,17,100,32)
        submit.title=project==nil ? "Open in Codex":"Add to project"
        submit.target=self;submit.action=#selector(confirm);submit.bezelStyle = .rounded
        place(submit,482,17,160,32)
        local()
    }
    func start(_ window:NSWindow){
        window.beginSheet(panel){[weak self] _ in
            self?.request?.cancel()
            self?.board?.library=nil
        }
        panel.makeFirstResponder(search)
    }
    func numberOfRows(in tableView:NSTableView)->Int {rows.count}
    func tableView(_ tableView:NSTableView,viewFor column:NSTableColumn?,row:Int)->NSView?{
        let item=rows[row]
        let cell=NSTableCellView(frame:Rect(x:0,y:0,width:596,height:47))
        for (i,text) in [item.title,item.context].enumerated(){
            let label=NSTextField(labelWithString:text)
            label.frame=Rect(x:8,y:i==0 ? 23:3,width:578,height:19)
            label.font=Design.font(i==0 ? 13:12,i==0)
            label.textColor=i==0 ? .labelColor:.secondaryLabelColor
            label.lineBreakMode = .byTruncatingTail
            cell.addSubview(label)
        }
        cell.toolTip=item.context
        return cell
    }
    func set(_ entries:[Entry],_ message:String?=nil){
        rows=entries;table.reloadData();table.deselectAll(nil)
        if !entries.isEmpty {table.selectRowIndexes([0],byExtendingSelection:false);table.scrollRowToVisible(0)}
        submit.isEnabled = !entries.isEmpty
        status.stringValue=message ?? "\(entries.count) sessions"
    }
    func local(){
        guard let model=board?.model,let index=model.index else{return}
        let q=search.stringValue.trimmingCharacters(in:.whitespacesAndNewlines)
        let root=project.flatMap{model.snapshot?.workstreams.projectRoots?[$0.id]}
        let linked=Set(project?.sessions.map{$0.id} ?? [])
        let filtered=index.rows.values.filter { row in
            guard !linked.contains(row.id) else{return false}
            if q.isEmpty,let p=project {
                return (root != nil && row.cwd==root) || row.projectId.map{"codex-project-"+$0==p.id}==true || model.snapshot?.overview.selectedThreads?[p.id]?.contains(row.id)==true
            }
            return q.isEmpty || (row.name ?? "").localizedCaseInsensitiveContains(q) || (row.currentTask ?? "").localizedCaseInsensitiveContains(q)
        }
        let sorted=filtered.sorted{($0.latestMessageAt ?? 0)>($1.latestMessageAt ?? 0)}
        set(sorted.map{Entry(id:$0.id,title:$0.name ?? "Untitled session",context:$0.currentTask ?? "")},project != nil && q.isEmpty ? "Project history · type to search all sessions":nil)
    }
    func controlTextDidChange(_ notification:Notification){modeChanged()}
    @objc func modeChanged(){
        request?.cancel()
        if modes.indexOfSelectedItem==0 {local()}
        else {set([],modes.indexOfSelectedItem>1 ? "Search uses the OpenAI API":"Press Search to search message content")}
    }
    @objc func runSearch(){
        guard let api=board?.model.api else{return}
        let mode=modes.indexOfSelectedItem
        if mode==0 {local();return}
        let q=search.stringValue.trimmingCharacters(in:.whitespacesAndNewlines)
        guard q.count>=2 else{set([],"Enter at least two characters");return}
        request?.cancel()
        set([],"Searching…")
        request=Task{[weak self] in
            do {
                let data=try await api.search(q,mode)
                try Task.checkCancellation()
                let items=(data["results"] as? [Object] ?? []).compactMap{r -> Entry? in
                    guard let id=r["id"] as? String else{return nil}
                    let title=(r["title"] ?? r["sessionTitle"]) as? String ?? "Untitled session"
                    let text=(r["snippet"] ?? r["summary"]) as? String ?? ""
                    return Entry(id:id,title:title,context:text)
                }
                self?.set(items)
            } catch {if !Task.isCancelled{self?.set([],"Couldn’t search. Try again.")}}
        }
    }
    @objc func dismiss(){panel.sheetParent?.endSheet(panel)}
    @objc func open(){
        guard let model=board?.model,rows.indices.contains(table.selectedRow) else{return}
        let id=rows[table.selectedRow].id
        if let s=model.projects.lazy.compactMap({$0.sessions.first{$0.id==id}}).first {model.open(s)}
        else if UUID(uuidString:id) != nil,let url=URL(string:"codex://threads/"+id){_ = model.openChat(url)}
    }
    @objc func confirm(){
        guard let project else{open();return}
        guard let board,rows.indices.contains(table.selectedRow) else{return}
        let id=rows[table.selectedRow].id
        guard board.model.index?.rows[id] != nil else {status.stringValue="Session unavailable";return}
        board.model.apply(.attach(project.id,id))
        dismiss()
    }
}
extension BoardCanvas {
    func browse(_ project:Project?=nil){
        guard library==nil,let window else{return}
        if searching {toggleFind(false)}
        library=SessionLibrary(self,project)
        library?.start(window)
    }
}
