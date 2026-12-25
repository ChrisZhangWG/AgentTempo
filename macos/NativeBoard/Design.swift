import AppKit
extension NSColor {
    convenience init(hex:Int) {
        self.init(srgbRed: CGFloat(hex >> 16)/255,green: CGFloat((hex >> 8)&255)/255,blue: CGFloat(hex&255)/255,alpha:1)
    }
}
extension ProjectDevice {
    // A template keeps the four square panes crisp and inherits the offline tint.
    static let windowsLogo: NSImage = {
        let image = NSImage(size: NSSize(width: 13, height: 13), flipped: false) { _ in
            NSColor.black.setFill()
            for x in [0, 7] {
                for y in [0, 7] {
                    NSRect(x: x, y: y, width: 6, height: 6).fill()
                }
            }
            return true
        }
        image.isTemplate = true
        return image
    }()

    private static let desktop = NSImage(systemSymbolName: "desktopcomputer", accessibilityDescription: "Remote")
        ?? NSImage(size: NSSize(width: 13, height: 13))
    private static let appleLogo = NSImage(systemSymbolName: "apple.logo", accessibilityDescription: "Mac")?
        .withSymbolConfiguration(.init(pointSize: 14, weight: .regular)) ?? desktop

    var logo: NSImage {
        if isWindows { return Self.windowsLogo }
        return remote ? Self.desktop : Self.appleLogo
    }
}

enum WindowsStatus: String {
    case online = "Online", connecting = "Connecting…", offline = "Offline"
    init(connection: String, hosts: [String:Bool]) {
        guard connection.hasPrefix("Local") else {
            self = connection == "Offline" ? .offline : .connecting
            return
        }
        var found = false
        for (host, online) in hosts where host.localizedCaseInsensitiveContains("windows") {
            found = true
            if !online { self = .offline; return }
        }
        self = found ? .online : .offline
    }
}

enum Design {
    static let radius:CGFloat = 12, control:CGFloat = 6, gap:CGFloat = 14, header:CGFloat = 38, row:CGFloat = 59
    static let names=["Light","Dark"]
    static func boardTheme(_ value:Int)->Int { value == 1 ? 1 : 0 }
    static let palettes = [
        [0xe8e8e3,0xf3f3ee,0xefefea,0x1c1c1a,0x464643,0x62625d,0x868680,0xdadad4,0xe7e7e1,0xdeded7,0x2e6ad6,0x1b7d47,0xb45309],
        [0x111112,0x19191b,0x161618,0xededeb,0xc4c4bf,0x9a9a95,0x6c6c68,0x262628,0x212123,0x29292c,0x86acff,0x66c48f,0xf0a458],
    ].map{$0.map(NSColor.init(hex:))}
    static func tone(_ rank:Int,_ dark:Bool=true)->NSColor {
        NSColor(hex:(dark ? [0x8eb4fa,0xb9a7f5,0x80c5c5,0xe2b372,0xe796b1,0x92cc90] : [0x2e6ad6,0x7656c8,0x1d8585,0xb06d12,0xc2456b,0x3f8a3a])[rank%6])
    }
    static func initials(_ name:String)->String {
        let words=name.split{$0.isWhitespace || "_-./".contains($0)}
        if let c=name.first,c.isLetter && !c.isASCII {return String(c)}
        return (words.count>1 ? words.prefix(2).map{String($0.prefix(1))}.joined():String(name.prefix(2))).uppercased()
    }
    /// Named view of one palette row, so sheets can use the board's colours
    /// without repeating index numbers.
    struct Palette {
        let canvas,surface,subtle,text,body,muted,faint,line,hover,pressed,accent,good,warn:NSColor
    }
    static func palette(_ theme:Int)->Palette {
        let c=palettes[boardTheme(theme)]
        return Palette(canvas:c[0],surface:c[1],subtle:c[2],text:c[3],body:c[4],muted:c[5],faint:c[6],
                       line:c[7],hover:c[8],pressed:c[9],accent:c[10],good:c[11],warn:c[12])
    }
    static func font(_ size:CGFloat,_ bold:Bool=false)->NSFont {
        NSFont(descriptor:menuFonts[bold ? 1:0],size:size) ?? .systemFont(ofSize:size,weight:bold ? .semibold:.regular)
    }
}
