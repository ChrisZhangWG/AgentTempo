import AppKit
let directory = URL(fileURLWithPath: CommandLine.arguments[1])
// The Dock mark uses one continuous white stroke. Keep the web favicon unchanged.
let svg = try String(contentsOfFile: "../../public/favicon.svg", encoding: .utf8)
    .replacingOccurrences(of: "#63D6FF", with: "#FFFFFF")
    .replacingOccurrences(of: "#F8FAFC", with: "#FFFFFF")
let source = NSImage(data: Data(svg.utf8))!
for size in [16, 32, 128, 256, 512] {
    for scale in [1, 2] {
        let edge = size * scale
        let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: edge, pixelsHigh: edge,
            bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
            colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)
        let rect = NSRect(x: 0, y: 0, width: edge, height: edge)
        let shadow = NSShadow()
        shadow.shadowOffset = NSSize(width: 0, height: -CGFloat(edge)*0.016)
        shadow.shadowBlurRadius = CGFloat(edge)*0.024
        shadow.set()
        source.draw(in: rect.insetBy(dx: CGFloat(edge)*0.04, dy: CGFloat(edge)*0.04))
        NSGraphicsContext.restoreGraphicsState()
        let name = "icon_\(size)x\(size)" + (scale == 2 ? "@2x" : "") + ".png"
        try bitmap.representation(using: .png, properties: [:])!.write(to: directory.appendingPathComponent(name))
    }
}
