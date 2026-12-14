import AppKit

enum Runtime {
    #if LAB_TEST
    static let benchmark = true
    #else
    static let benchmark = false
    #endif
    static let smoke = CommandLine.arguments.contains("--native-check")
    static let isolated = benchmark || smoke
    @MainActor static func connect() -> Model {
        #if LAB_TEST
        let port=Int(CommandLine.arguments[1].split(separator:":").last!)!
        precondition(port>1024 && port != 4319)
        let model=Model(api:Service(port:port))
        model.openChat={_ in true}
        return model
        #else
        return Model(api:Service(port:4319))
        #endif
    }
    static func tools() {
        guard !isolated else{return}
        NSWorkspace.shared.open(URL(string:"http://127.0.0.1:4319/self-tools/")!)
    }
}
