import AppKit
@MainActor final class Desktop:NSObject, NSWindowDelegate {
    let model:Model
    var window:NSWindow?
    var canvas:BoardCanvas?
    var isOpen:Bool{window != nil}
    init(model:Model){self.model=model}
    func sync(){canvas?.sync();Lab.persist()}
    @objc func showBoard(){show()}
    func show(){
        if window==nil {
            guard let screen=NSScreen.screens.first(where:{$0.localizedName.contains("Built-in")}) ?? NSScreen.main else{return}
            let a=screen.visibleFrame
            let w=min(1223,a.width),h=min(843,a.height)
            let win=NSWindow(contentRect:Rect(x:a.midX-w/2,y:a.midY-h/2,width:w,height:h),styleMask:[.titled,.closable,.miniaturizable,.resizable,.fullSizeContentView],backing:.buffered,defer:false)
            win.title="AgentTempo Native Lab";win.titleVisibility = .hidden;win.titlebarAppearsTransparent=true
            win.titlebarSeparatorStyle = .none
            win.minSize=NSSize(width:min(840,w),height:500);win.isReleasedWhenClosed=false;win.isRestorable=false
            win.delegate=self;win.acceptsMouseMovedEvents=true
            let board=BoardCanvas(model,frame:Rect(x:0,y:0,width:w,height:h))
            win.contentView=board;win.appearance=NSAppearance(named:board.theme==1 ? .darkAqua:.aqua)
            window=win;canvas=board;model.checkFolders()
        }
        if Lab.benchmark || Lab.smoke {window?.ignoresMouseEvents=true;window?.level=NSWindow.Level(rawValue:-2);window?.orderFrontRegardless()}
        else {NSApp.setActivationPolicy(.regular);NSApp.activate(ignoringOtherApps:true);window?.makeKeyAndOrderFront(nil)}
        window?.makeFirstResponder(canvas)
        if Lab.smoke {
            DispatchQueue.main.asyncAfter(deadline:.now()+3) { [self] in
                print("SMOKE",model.projects.count,canvas?.slots.count ?? -1)
                fflush(stdout)
                NSApp.terminate(nil)
            }
        }
    }
    func windowWillClose(_ notification:Notification){
        canvas?.timer?.invalidate();window?.delegate=nil;window?.contentView=nil;canvas=nil;window=nil
        DispatchQueue.main.asyncAfter(deadline:.now()+1) { [weak self] in
            if self?.window == nil { _ = malloc_zone_pressure_relief(nil,0) }
        }
        NSApp.setActivationPolicy(.accessory)
    }
    @objc func find(){show();canvas?.toggleFind(true)}
    @objc func reload(){model.refresh()}
    func installMenus(){
        let bar=NSMenu()
        func group(_ name:String)->NSMenu{
            let menu=NSMenu(title:name);bar.addItem(withTitle:name,action:nil,keyEquivalent:"").submenu=menu;return menu
        }
        group("Lab").addItem(withTitle:"Quit Native Lab",action:#selector(NSApplication.terminate(_:)),keyEquivalent:"q")
        let file=group("File")
        file.addItem(withTitle:"Open Board",action:#selector(showBoard),keyEquivalent:"0").target=self
        file.addItem(withTitle:"Close",action:#selector(NSWindow.performClose(_:)),keyEquivalent:"w")
        let edit=group("Edit")
        for (name,action,key) in [("Cut","cut:","x"),("Copy","copy:","c"),("Paste","paste:","v"),("Select All","selectAll:","a")]{
            edit.addItem(withTitle:name,action:Selector(action),keyEquivalent:key)
        }
        edit.addItem(withTitle:"Find project",action:#selector(find),keyEquivalent:"f").target=self
        edit.addItem(withTitle:"Refresh",action:#selector(reload),keyEquivalent:"r").target=self
        NSApp.mainMenu=bar
    }
    func runTests(){
        #if LAB_TEST
        Task{await testLoop()}
        #endif
    }
}
