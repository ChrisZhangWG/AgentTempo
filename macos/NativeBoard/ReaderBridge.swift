import AppKit
import WebKit

// Only the bundled parent can request the Reader. The child is a same-origin
// srcdoc with no third-party scripts, navigation, or external image loads.
@MainActor final class ReaderBridge: NSObject, WKScriptMessageHandlerWithReply {
    weak var host:ReaderHost?
    let file: URL
    init(directory: URL = FileManager.default.homeDirectoryForCurrentUser
        .appendingPathComponent("Library/Application Support/AgentTempo/Reader")) {
        file = directory.appendingPathComponent("reader.json")
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler reply: @escaping (Any?, String?) -> Void) {
        guard let packet = message.body as? [String:String], let action = packet["action"],
              message.frameInfo.isMainFrame == ["load","ready","board","geometry"].contains(action),
              message.webView?.url?.absoluteString == "http://127.0.0.1:3000/" else {
            reply(nil, "Invalid context"); return
        }
        let value = packet["value"] ?? ""
        do {
            switch action {
            case "find":
                reply(true,nil)
                host?.desktop?.find()
            case "board":
                reply(true,nil)
                host?.desktop?.showBoard()
            case "ready":
                host?.ready=true
                reply(true,nil)
            case "geometry":
                if let rows=try? JSONDecoder().decode([[Double]].self,from:Data(value.utf8)),
                   let header=rows.first,header.count==2 {
                    host?.bar=NSSize(width:header[0],height:header[1])
                    host?.controls=rows.dropFirst().compactMap { r in
                        guard r.count==4 else{return nil}
                        return NSRect(x:r[0],y:r[1],width:r[2],height:r[3])
                    }
                }
                reply(true,nil)
            case "load":
                guard let resource = Bundle.main.url(forResource:"Reader", withExtension:"html") else {
                    reply(nil,"Reader unavailable"); return
                }
                var data = [String:String]()
                if FileManager.default.fileExists(atPath:file.path) {
                    data = try JSONDecoder().decode([String:String].self, from:Data(contentsOf:file))
                }
                let mode=host?.pendingMode?.rawValue ?? "read"
                host?.pendingMode=nil
                reply(["html":try String(contentsOf:resource,encoding:.utf8),"data":data,"mode":mode,"status":host?.desktop?.canvas?.saveLabel ?? ""],nil)
            case "save":
                let bytes = Data(value.utf8)
                let data = try JSONDecoder().decode([String:String].self,from:bytes)
                guard data.keys.allSatisfy({ $0.hasPrefix("still-reader-") }) else {
                    reply(nil,"Invalid data");return
                }
                try FileManager.default.createDirectory(at:file.deletingLastPathComponent(),withIntermediateDirectories:true,
                    attributes:[.posixPermissions:0o700])
                try bytes.write(to:file,options:.atomic)
                reply(true,nil)
            case "copy":
                NSPasteboard.general.clearContents()
                if NSPasteboard.general.setString(value,forType:.string) { reply(true,nil) }
                else { reply(nil,"Copy failed") }
            case "paste":
                let pb = NSPasteboard.general
                reply(["plainText":pb.string(forType:.string) ?? "", "html":pb.string(forType:.html) ?? ""],nil)
            case "download":
                guard let window = message.webView?.window else { reply(nil,"No window");return }
                let panel = NSSavePanel()
                panel.nameFieldStringValue = "codex-document.md"
                panel.beginSheetModal(for:window) { response in
                    guard response == .OK, let url = panel.url else { reply(false,nil);return }
                    do {try value.write(to:url,atomically:true,encoding:.utf8);reply(true,nil)}
                    catch { reply(nil,error.localizedDescription) }
                }
            default: reply(nil,"Unknown action")
            }
        } catch { reply(nil,error.localizedDescription) }
    }
}
