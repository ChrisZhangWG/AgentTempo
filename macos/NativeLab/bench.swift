#if LAB_TEST
import AppKit
@MainActor extension Desktop {
    func testLoop() async {
        while let cmd=await Task.detached(operation:{readLine()}).value {
            switch cmd {
            case "board":show();print("RESULT ok")
            case "close":window?.close();print("RESULT ok")
            case "refresh":model.refresh();print("RESULT ok")
            case "verify":do{try await verify();print("RESULT pass")}catch{print("RESULT failed",error)}
            case "drag":
                await Gesture.run(window!)
                print("RESULT",String(data:try! JSONSerialization.data(withJSONObject:Gesture.samples),encoding:.utf8)!)
            case "photo":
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
