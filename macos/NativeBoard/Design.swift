import AppKit
extension NSColor {
    convenience init(hex:Int) {
        self.init(srgbRed: CGFloat(hex >> 16)/255,green: CGFloat((hex >> 8)&255)/255,blue: CGFloat(hex&255)/255,alpha:1)
    }
}
enum Design {
    static let radius:CGFloat = 12, control:CGFloat = 6, gap:CGFloat = 14, header:CGFloat = 38, row:CGFloat = 59
    static let names=["Light","Dark","Eye comfort","HKUL"]
    static let palettes = [
        [0xf6f6f4,0xffffff,0xfbfbfa,0x1c1c1a,0x464643,0x6d6d68,0x9a9a94,0xe8e8e4,0xf3f3f0,0xebebe7,0x2e6ad6,0x1b7d47,0xb45309],
        [0x111112,0x19191b,0x161618,0xededeb,0xc4c4bf,0x9a9a95,0x6c6c68,0x262628,0x212123,0x29292c,0x86acff,0x66c48f,0xf0a458],
        [0xe6ebdd,0xf3f5eb,0xedf1e4,0x2d382c,0x45503e,0x5f6b59,0x869180,0xd4dbc9,0xe9eee0,0xdde5d2,0x3a6780,0x3f6a3e,0x8b5f20],
        [0xf4f4ee,0xfffffb,0xf9f9f4,0x233830,0x3e5448,0x627366,0x8a968a,0xe1e6dc,0xf1f4ec,0xe5ebdf,0x2f6599,0x2f6b4b,0x8a5c1f]
    ].map{$0.map(NSColor.init(hex:))}
    static func tone(_ rank:Int,_ dark:Bool=true)->NSColor {
        NSColor(hex:(dark ? [0x8eb4fa,0xb9a7f5,0x80c5c5,0xe2b372,0xe796b1,0x92cc90] : [0x2e6ad6,0x7656c8,0x1d8585,0xb06d12,0xc2456b,0x3f8a3a])[rank%6])
    }
    static func initials(_ name:String)->String {
        let words=name.split{$0.isWhitespace || "_-./".contains($0)}
        if let c=name.first,c.isLetter && !c.isASCII {return String(c)}
        return (words.count>1 ? words.prefix(2).map{String($0.prefix(1))}.joined():String(name.prefix(2))).uppercased()
    }
    static func font(_ size:CGFloat,_ bold:Bool=false)->NSFont {
        NSFont(descriptor:menuFonts[bold ? 1:0],size:size) ?? .systemFont(ofSize:size,weight:bold ? .semibold:.regular)
    }
}
