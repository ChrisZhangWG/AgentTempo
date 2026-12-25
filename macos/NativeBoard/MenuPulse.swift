import AppKit

// AppKit copies the template image to a separate status window for each screen.
// Animate just the cutout on every copy. Keep the native button, text and events.
@MainActor final class MenuPulse {
    private var installed = [(host: CALayer, mask: CALayer)]()
    private var cutout = NSRect.zero

    func stop() {
        guard !installed.isEmpty else { return }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        for (host, mask) in installed where host.mask === mask { host.mask = nil }
        installed.removeAll()
        CATransaction.commit()
    }

    @discardableResult
    func start(_ button: NSStatusBarButton) -> Bool {
        guard let main = button.window, let root = main.contentView, let cell = button.cell else {
            stop()
            return false
        }
        let icon = button.convert(cell.imageRect(forBounds: button.bounds), to: root)
        // Tempo owns one status item. Ignore regular app windows and panels.
        let windows = NSApp.windows.filter {
            type(of: $0) == type(of: main) && $0.level == main.level &&
            abs($0.frame.width - main.frame.width) <= 1 && $0.frame.height <= 40
        }
        guard !windows.isEmpty, icon.width == 18, icon.height == 18 else {
            stop()
            return false
        }
        if cutout == icon && installed.count == windows.count && windows.allSatisfy({ w in
            installed.contains { host, mask in
                host === w.contentView?.layer && host.mask === mask && mask.frame == host.bounds &&
                mask.contentsScale == w.backingScaleFactor && mask.animation(forKey: "pulse") != nil
            }
        }) { return true }

        CATransaction.begin()
        CATransaction.setDisableActions(true)
        defer { CATransaction.commit() }
        stop()
        let start = CACurrentMediaTime()
        cutout = icon
        for window in windows {
            guard let view = window.contentView, let host = view.layer, host.mask == nil,
                  !view.isFlipped, view.bounds.contains(icon),
                  let mask = makeMask(view.bounds, icon, window.backingScaleFactor, start) else {
                stop()
                return false
            }
            host.mask = mask
            installed.append((host, mask))
        }
        return true
    }

    private func makeMask(_ bounds: NSRect, _ icon: NSRect, _ scale: CGFloat, _ start: CFTimeInterval) -> CALayer? {
        // Same nine crossbar strengths and 160 ms steps as the original icon.
        var frames = [CGImage]()
        for i in 0...8 {
            guard let g = CGContext(data: nil, width: Int((bounds.width * scale).rounded()),
                                    height: Int((bounds.height * scale).rounded()), bitsPerComponent: 8,
                                    bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
                                    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
            g.scaleBy(x: scale, y: scale)
            g.setFillColor(NSColor.white.cgColor)
            g.fill(bounds)
            g.setBlendMode(.destinationOut)
            g.setAlpha(0.24 + 0.76 * CGFloat(i) / 8)
            g.setLineWidth(1.7)
            g.setLineCap(.round)
            g.move(to: CGPoint(x: icon.minX + 5.8, y: icon.maxY - 10.5))
            g.addLine(to: CGPoint(x: icon.minX + 12.2, y: icon.maxY - 10.5))
            g.strokePath()
            guard let frame = g.makeImage() else { return nil }
            frames.append(frame)
        }
        let mask = CALayer()
        mask.frame = bounds
        mask.contentsScale = scale
        mask.contents = frames[8]
        let cycle = CAKeyframeAnimation(keyPath: "contents")
        cycle.values = (0..<16).map { frames[abs(8 - $0)] }
        cycle.calculationMode = .discrete
        cycle.duration = 2.56
        cycle.repeatCount = .infinity
        cycle.beginTime = start
        mask.add(cycle, forKey: "pulse")
        return mask
    }
}
