#if LAB_TEST
import AppKit
import WebKit
@MainActor extension Desktop {
    func testLoop() async {
        while let cmd=await Task.detached(operation:{readLine()}).value {
            switch cmd {
            case "board":show();print("RESULT ok")
            case "close":window?.close();print("RESULT ok")
            case "refresh":model.refresh();print("RESULT ok")
            case "reader","read","write":
                if cmd=="reader"{openReader()} else {canvas?.activate(cmd=="write" ? .writer:.reader)}
                for _ in 0..<150 {
                    if readerHost?.ready==true{break}
                    try? await Task.sleep(for:.milliseconds(55))
                }
                print("RESULT",readerHost?.ready==true)
            case "active":print("RESULT",canvas?.reading==true,readerHost?.controls.count ?? 0)
            case "back":showBoard();print("RESULT",readerHost?.web.isHidden==true)
            case "finish":
                window?.performClose(nil)
                try? await Task.sleep(for:.milliseconds(400))
                print("RESULT",window==nil && readerHost==nil)
            case "reader-photo":
                if let image=try? await readerHost?.web.takeSnapshot(configuration:nil),
                   let bytes=image.tiffRepresentation,let rep=NSBitmapImageRep(data:bytes) {
                    try? rep.representation(using:.png,properties:[:])?.write(to:Bundle.main.bundleURL.appendingPathComponent("reader.png"))
                }
                print("RESULT ok")
            case let s where s.hasPrefix("js:"):
                do {
                    let value=try await readerHost?.web.evaluateJavaScript("(()=>{let w=page.contentWindow,d=w.document;"+String(s.dropFirst(3))+"})()")
                    print("RESULT",value ?? "nil")
                }catch{print("RESULT error",error)}
            case "verify":do{try await verify();print("RESULT pass")}catch{print("RESULT failed",error)}
            case "drag":
                await Gesture.run(window!)
                print("RESULT",String(data:try! JSONSerialization.data(withJSONObject:Gesture.samples),encoding:.utf8)!)
            case "light-photo","photo":
                if cmd=="light-photo" {canvas?.setTheme(0);canvas?.displayIfNeeded()}
                guard let c=canvas,let rep=c.bitmapImageRepForCachingDisplay(in:c.bounds) else{print("RESULT failed");break}
                c.cacheDisplay(in:c.bounds,to:rep)
                try! rep.representation(using:.png,properties:[:])!.write(to:Bundle.main.bundleURL.appendingPathComponent("board.png"))
                print("RESULT ok")
            default:print("RESULT",model.projects.count,model.focus.count,model.focus.flatMap{$0.sessions}.count,canvas?.slots.count ?? 0)
            }
            fflush(stdout)
        }
        exit(0)
    }
}
#endif
