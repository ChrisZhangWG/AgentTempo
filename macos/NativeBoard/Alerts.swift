import AppKit

extension Model {
    var mode:String {snapshot?.notifications?.mode ?? "quiet"}
    var alertName:String {mode.capitalized}
}

extension BoardCanvas {
    func chooseAlerts(){
        let menu=NSMenu()
        for (mode,caption) in [("quiet","Quiet · No system alerts"),("balanced","Balanced · Needs you and disconnects"),("immediate","Immediate · Also result ready")] {
            let item=menu.addItem(withTitle:caption,action:#selector(alertSelected(_:)),keyEquivalent:"")
            item.representedObject=mode
            item.target=self
            item.state=model.mode==mode ? .on:.off
        }
        menu.popUp(positioning:nil,at:pointer,in:self)
    }
    @objc func alertSelected(_ item:NSMenuItem){
        if let value=item.representedObject as? String {model.apply(.alerts(value))}
    }
}

@MainActor final class AlertRouter {
    private var previous=[String:Double]()
    private var configured:Data?
    private var connected:Bool?
    private var posting:Task<Void,Never>?
    private var pending: (Data,Object)?
    func update(_ model:Model){
        guard !Runtime.smoke,model.snapshot != nil else{return}
        let online=model.connection.hasPrefix("Local")
        let mode=model.mode
        let api=model.api
        if !online {
            if connected==true && mode != "quiet" {
                Task{try? await api.notify("native-alert",["title":"AgentTempo","body":"Local connection interrupted"])}
            }
            connected=false
            configured=nil
            return
        }
        let sessions=model.projects.flatMap{p in p.sessions.map{(p,$0)}}
        let links=sessions.map{p,s in ["threadId":s.id,"workstreamId":p.id,"workstreamTitle":p.name]}
        let object:Object=["mode":mode,"links":links]
        if let bytes=try? JSONSerialization.data(withJSONObject:object,options:.sortedKeys),bytes != configured {
            configured=bytes
            pending=(bytes,object)
            if posting==nil {
                posting=Task{
                    defer{posting=nil}
                    while let (key,packet)=pending {
                        pending=nil
                        do {try await api.notify("alert-config",packet)}
                        catch {if configured==key{configured=nil}}
                    }
                }
            }
        }
        var current=[String:Double]()
        for (p,s) in sessions where current[s.id]==nil {
            current[s.id]=s.completed
            if connected==true,mode=="immediate",s.unread,let old=previous[s.id],s.completed>old {
                Task{try? await api.notify("native-alert",["title":p.name,"body":String(s.name.prefix(220))])}
            }
        }
        previous=current
        connected=true
    }
}
