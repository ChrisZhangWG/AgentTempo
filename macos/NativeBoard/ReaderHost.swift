import AppKit
import WebKit

@MainActor final class ReaderHost:NSObject, WKNavigationDelegate {
    let web:WKWebView
    let bridge:ReaderBridge
    weak var desktop:Desktop?
    var bar=NSSize.zero,controls=[NSRect]()
    var pendingMode:ReaderMode?
    var ready=false {didSet{if ready {present()}}}
    private var presentation=0

    // Keep the board visible until the requested workspace has mounted.
    func present(){
        guard !web.isHidden else{return}
        presentation += 1
        let ticket=presentation
        guard ready else {
            // Preserve the host's error message if the bundle cannot load.
            DispatchQueue.main.asyncAfter(deadline:.now()+2) { [weak self] in
                guard let self,!ready,presentation==ticket,!web.isHidden else{return}
                web.alphaValue=1
            }
            return
        }
        let mode=pendingMode?.rawValue ?? ""
        pendingMode=nil
        // The initial document has already mounted and focused its chosen mode.
        let reveal: () -> Void = { [weak self] in
            guard let self,presentation==ticket,!web.isHidden else{return}
            // The toolbar stays still. Only the document fades, inside WebKit.
            self.web.alphaValue=1
        }
        if mode.isEmpty {reveal();return}
        let status=desktop?.canvas?.saveLabel ?? ""
        web.callAsyncJavaScript("window.selectWorkspace(mode,status)",arguments:["mode":mode,"status":status],in:nil,in:.page){ _ in reveal() }
    }
    var crashed=false
    init(_ owner:Desktop,canvas:BoardCanvas){
        desktop=owner
        let config=WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        if Runtime.isolated {
            bridge=ReaderBridge(directory:Bundle.main.bundleURL.appendingPathComponent("FixtureReader"))
        }else{bridge=ReaderBridge()}
        config.userContentController.addScriptMessageHandler(bridge,contentWorld:.page,name:"reader")
        web=WKWebView(frame:canvas.bounds,configuration:config)
        super.init()
        web.alphaValue=0
        web.autoresizingMask=[.width,.height]
        web.navigationDelegate=self
        bridge.host=self
        (owner.window as? WorkspaceWindow)?.reader=self
        canvas.addSubview(web)
        load()
    }
    func load(){
        guard let url=Bundle.main.url(forResource:"ReaderHost",withExtension:"html"),
              let bytes=try? Data(contentsOf:url) else{return}
        web.load(bytes,mimeType:"text/html",characterEncodingName:"utf-8",baseURL:URL(string:"http://127.0.0.1:3000/")!)
    }
    func webView(_ webView:WKWebView,decidePolicyFor action:WKNavigationAction,decisionHandler:@escaping(WKNavigationActionPolicy)->Void){
        let u=action.request.url?.absoluteString
        let allowed=action.navigationType == .other && ["http://127.0.0.1:3000/","about:srcdoc","about:blank"].contains(u)
        decisionHandler(allowed ? .allow:.cancel)
    }
    func webViewWebContentProcessDidTerminate(_ webView:WKWebView){
        crashed=true
        ready=false
        desktop?.showBoard()
        desktop?.canvas?.toast("Reader closed unexpectedly. Reopen to load the last save.")
    }
    func canClose(_ done:@escaping(Bool)->Void){
        guard ready else{done(true);return}
        web.window?.makeFirstResponder(nil)
        web.evaluateJavaScript("window.safe()"){value,error in done(error==nil && value as? Bool==true)}
    }
    func dispose(){
        web.configuration.userContentController.removeScriptMessageHandler(forName:"reader",contentWorld:.page)
        web.navigationDelegate=nil;web.stopLoading();web.removeFromSuperview()
    }
}
enum ReaderMode:String {case read,write}
extension Desktop {
    func openReader(_ mode:ReaderMode?=nil){
        if window==nil {show()}
        guard let canvas,let window,window.attachedSheet==nil else{return}
        if readerHost?.crashed==true {readerHost?.dispose();readerHost=nil}
        if canvas.searching || canvas.detail != nil || canvas.drag != nil {canvas.cancel()}
        if readerHost==nil {readerHost=ReaderHost(self,canvas:canvas)}
        guard let host=readerHost else{return}
        if !canvas.reading {host.web.alphaValue=0}
        if let mode {host.pendingMode=mode}
        canvas.reading=true
        canvas.clearSpinners()
        host.web.isHidden=false
        window.makeFirstResponder(host.web)
        host.present()
    }
    func returnToBoard(){
        guard let canvas,canvas.reading else{return}
        canvas.reading=false
        readerHost?.web.evaluateJavaScript("window.suspend()")
        readerHost?.web.isHidden=true
        window?.makeFirstResponder(canvas)
        canvas.sync()
    }
    func windowShouldClose(_ sender:NSWindow)->Bool {
        guard readerHost != nil else{return true}
        checkSave{ok in if ok{sender.close()}}
        return false
    }
    func checkSave(_ done:@escaping(Bool)->Void){
        guard let host=readerHost else{done(true);return}
        guard !checkingSave else{done(false);return}
        checkingSave=true
        host.canClose{[weak self] ok in
            self?.checkingSave=false
            if !ok {
                self?.openReader()
                let alert=NSAlert()
                alert.messageText="Still Reader is saving"
                alert.informativeText="Wait for the save to finish or retry before closing."
                if let win=self?.window{alert.beginSheetModal(for:win)}
            }
            done(ok)
        }
    }
}

final class WorkspaceWindow:NSWindow {
    weak var reader:ReaderHost?
    private(set) var originalFrame:NSRect?
    override func close(){
        // The last accelerated display may outlive its NSWindow. Only after
        // ordering out, replace the large backing surface with a small one.
        if !styleMask.contains(.fullScreen),!isMiniaturized,let board=contentView as? BoardCanvas {
            originalFrame=frame
            orderOut(nil)
            reader?.web.removeFromSuperview()
            board.clearSpinners()
            board.transition?.invalidate()
            minSize = .zero
            // Match the tested pixel size on both 1x and Retina displays.
            // Smaller buffers can bypass the accelerated path altogether.
            let scale=max(1,backingScaleFactor)
            setContentSize(NSSize(width:640/scale,height:440/scale))
            board.needsDisplay=true
            board.display()
            CATransaction.flush()
        }
        super.close()
    }
    override func sendEvent(_ event:NSEvent) {
        if event.type == .leftMouseDown,let reader,!reader.web.isHidden,
           !styleMask.contains(.fullScreen),abs(frame.width-reader.bar.width)<2 {
            let p=NSPoint(x:event.locationInWindow.x,y:frame.height-event.locationInWindow.y)
            if p.y>4,p.y<reader.bar.height,p.x>78,p.x<frame.width-5,
               !reader.controls.contains(where:{$0.contains(p)}) {
                makeKeyAndOrderFront(nil)
                if event.clickCount==2 {performZoom(nil)}else{performDrag(with:event)}
                return
            }
        }
        super.sendEvent(event)
    }
}
