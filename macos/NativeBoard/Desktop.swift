import AppKit
@MainActor final class Desktop:NSObject, NSWindowDelegate {
    let model:Model
    var readerHost:ReaderHost?
    var checkingSave=false
    var window:NSWindow?
    var canvas:BoardCanvas?
    var isOpen:Bool{window != nil}
    init(model:Model){self.model=model}
    let alerts=AlertRouter()
    func sync(){
        alerts.update(model)
        canvas?.sync()
        if !model.error.isEmpty && canvas?.notice != model.error {canvas?.toast(model.error)}
    }
    @objc func showBoard(){returnToBoard();show()}
    func show(){
        if window==nil {
            guard let screen=NSScreen.screens.first(where:{$0.localizedName.contains("Built-in")}) ?? NSScreen.main else{return}
            let a=screen.visibleFrame
            let w=min(1223,a.width),h=min(843,a.height)
            let win=WorkspaceWindow(contentRect:Rect(x:a.midX-w/2,y:a.midY-h/2,width:w,height:h),styleMask:[.titled,.closable,.miniaturizable,.resizable,.fullSizeContentView],backing:.buffered,defer:false)
            win.title="AgentTempo";win.titleVisibility = .hidden;win.titlebarAppearsTransparent=true
            win.titlebarSeparatorStyle = .none
            win.minSize=NSSize(width:min(840,w),height:500);win.isReleasedWhenClosed=false;win.isRestorable=false
            if !Runtime.isolated,let saved=UserDefaults.standard.string(forKey:"BoardFrame") {
                let rect=NSRectFromString(saved)
                if NSScreen.screens.contains(where:{$0.visibleFrame.contains(rect)}) {win.setFrame(rect,display:false)}
            }
            model.fullBoard=true;model.refresh()
            win.delegate=self;win.acceptsMouseMovedEvents=true
            let board=BoardCanvas(model,frame:Rect(x:0,y:0,width:w,height:h))
            win.contentView=board;win.appearance=NSAppearance(named:board.theme==1 ? .darkAqua:.aqua)
            board.openReader={ [weak self] in self?.openReader() }
            window=win;canvas=board;model.checkFolders()
        }
        if Runtime.isolated {window?.ignoresMouseEvents=true;window?.level=NSWindow.Level(rawValue:-2);window?.orderFrontRegardless()}
        else {NSApp.setActivationPolicy(.regular);NSApp.activate(ignoringOtherApps:true);window?.deminiaturize(nil);window?.makeKeyAndOrderFront(nil)}
        if canvas?.reading==true{window?.makeFirstResponder(readerHost?.web)}else{window?.makeFirstResponder(canvas)}
        if Runtime.smoke {
            DispatchQueue.main.asyncAfter(deadline:.now()+3) { [self] in
                print("SMOKE",model.projects.count,canvas?.slots.count ?? -1,model.connection,model.mode,canvas?.theme ?? -1,canvas?.stacked.count ?? -1)
                if let c=canvas,let path=ProcessInfo.processInfo.environment["AT_CHECK_IMAGE"],
                   let bitmap=c.bitmapImageRepForCachingDisplay(in:c.bounds) {
                    c.cacheDisplay(in:c.bounds,to:bitmap)
                    FileManager.default.createFile(atPath:path,contents:bitmap.representation(using:.png,properties:[:]),attributes:[.posixPermissions:0o600])
                }
                fflush(stdout)
                NSApp.terminate(nil)
            }
        }
    }
    func windowWillClose(_ notification:Notification){
        if !Runtime.isolated,let window,!window.styleMask.contains(.fullScreen){
            UserDefaults.standard.set(NSStringFromRect((window as? WorkspaceWindow)?.originalFrame ?? window.frame),forKey:"BoardFrame")
        }
        readerHost?.dispose();readerHost=nil
        // The model already stores only display fields. Use the compact
        // endpoint on the next event instead of fetching every chat at close.
        model.fullBoard=false
        canvas?.transition?.invalidate()
        canvas?.timer?.invalidate();window?.delegate=nil;window?.contentView=nil;canvas=nil;window=nil
        DispatchQueue.main.asyncAfter(deadline:.now()+1) { [weak self] in
            if self?.window == nil { _ = malloc_zone_pressure_relief(nil,0) }
        }
        NSApp.setActivationPolicy(.accessory)
    }
    @objc func searchHistory(){showBoard();canvas?.browse()}
    @objc func reader(){openReader()}
    @objc func find(){showBoard();canvas?.toggleFind(true)}
    @objc func reload(){model.refresh()}
    func installMenus(){
        let bar=NSMenu()
        func group(_ name:String)->NSMenu{
            let menu=NSMenu(title:name);bar.addItem(withTitle:name,action:nil,keyEquivalent:"").submenu=menu;return menu
        }
        group("AgentTempo").addItem(withTitle:"Quit AgentTempo",action:#selector(NSApplication.terminate(_:)),keyEquivalent:"q")
        let file=group("File")
        file.addItem(withTitle:"Open Board",action:#selector(showBoard),keyEquivalent:"1").target=self
        file.addItem(withTitle:"Close",action:#selector(NSWindow.performClose(_:)),keyEquivalent:"w")
        file.addItem(withTitle:"Still Reader",action:#selector(reader),keyEquivalent:"2").target=self
        file.addItem(withTitle:"Show AgentTempo",action:#selector(showBoard),keyEquivalent:"0").target=self
        let edit=group("Edit")
        edit.addItem(withTitle:"Undo",action:Selector(("undo:")),keyEquivalent:"z")
        let redo=edit.addItem(withTitle:"Redo",action:Selector(("redo:")),keyEquivalent:"z")
        redo.keyEquivalentModifierMask=[.command,.shift]
        for (name,action,key) in [("Cut","cut:","x"),("Copy","copy:","c"),("Paste","paste:","v"),("Select All","selectAll:","a")]{
            edit.addItem(withTitle:name,action:Selector(action),keyEquivalent:key)
        }
        edit.addItem(withTitle:"Find project",action:#selector(find),keyEquivalent:"f").target=self
        let lookup=edit.addItem(withTitle:"Search sessions",action:#selector(searchHistory),keyEquivalent:"f")
        lookup.keyEquivalentModifierMask=[.command,.shift];lookup.target=self
        edit.addItem(withTitle:"Refresh",action:#selector(reload),keyEquivalent:"r").target=self
        NSApp.mainMenu=bar
    }
    func runTests(){
        #if LAB_TEST
        Task{await testLoop()}
        #endif
    }
}
