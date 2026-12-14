#if LAB_TEST
import AppKit
@MainActor final class DragSampler:NSObject {
    weak var canvas:BoardCanvas?
    @objc func sample(_ link:CADisplayLink){
        if let carry=canvas?.carry{Gesture.rendered(carry.frame.origin)}
    }
}
@MainActor enum Gesture {
    static var samples=[Double]()
    static var previous = NSPoint.zero
    static func rendered(_ p:NSPoint){
        if previous != p{samples.append(CACurrentMediaTime()*1000);previous=p}
    }
    static weak var destination:NSView?
    static func send(_ win:NSWindow,_ type:NSEvent.EventType,_ p:NSPoint,_ count:Int=1){
        let loc=NSPoint(x:p.x,y:win.frame.height-p.y)
        if let event=NSEvent.mouseEvent(with:type,location:loc,modifierFlags:[],timestamp:ProcessInfo.processInfo.systemUptime,windowNumber:win.windowNumber,context:nil,eventNumber:1,clickCount:count,pressure:1){
            if type == .leftMouseDown {
                destination = win.contentView?.hitTest(loc) ?? win.contentView
                destination?.mouseDown(with:event)
            } else if type == .leftMouseDragged {destination?.mouseDragged(with:event)}
            else {destination?.mouseUp(with:event);destination=nil}
        }
    }
    static func run(_ win:NSWindow) async{
        samples=[];previous = .zero
        let watcher=DragSampler()
        watcher.canvas=win.contentView as? BoardCanvas
        let frames=win.displayLink(target:watcher,selector:#selector(DragSampler.sample(_:)))
        frames.add(to:.main,forMode:.common)
        defer{frames.invalidate()}
        send(win,.leftMouseDown,NSPoint(x:115,y:89))
        let start=CACurrentMediaTime()
        for i in 1...180{
            let elapsed=CACurrentMediaTime()-start
            let left=Double(i)/60-elapsed
            if left>0 {try? await Task.sleep(for:.seconds(left))}
            let x=Double(i)/180
            send(win,.leftMouseDragged,NSPoint(x:120+182*(1-cos(x*Double.pi*4))/2,y:89+18*sin(x*Double.pi)))
        }
        try? await Task.sleep(for:.milliseconds(90))
        send(win,.leftMouseUp,NSPoint(x:120,y:89))
        try? await Task.sleep(for:.milliseconds(330))
    }
}
#endif
