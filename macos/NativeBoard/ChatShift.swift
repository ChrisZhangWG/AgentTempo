import AppKit

// Keep hit testing in the original slots. Only visual positions change during a drag.
struct ChatShift: Equatable {
    let from: Int
    let to: Int

    init?(_ rows: [Session], moving id: String, proposed: Int) {
        guard let index = rows.firstIndex(where: { $0.id == id }) else { return nil }
        from = index
        let pins = rows.prefix(while: { $0.pinned }).count
        if rows[index].pinned {
            to = min(max(0, proposed), max(0, pins - 1))
        } else {
            to = min(max(pins, proposed), rows.count - 1)
        }
    }

    func offset(_ index: Int) -> Int {
        if index > from && index <= to { return -1 }
        if index < from && index >= to { return 1 }
        return 0
    }

    func before(_ rows: [Session]) -> String? {
        let index = to > from ? to + 1 : to
        return rows.indices.contains(index) ? rows[index].id : nil
    }
}

@MainActor final class BoardRowMotion {
    private var start = [CGFloat]()
    private var goal = [CGFloat]()
    private var began = 0.0
    private var timer: Timer?
    var landing: ChatPosition?
    private var progress: Double {
        min(1, (ProcessInfo.processInfo.systemUptime - began) / 0.15)
    }
    func offset(_ index: Int) -> CGFloat {
        guard goal.indices.contains(index) else { return 0 }
        return goal[index] + (start[index] - goal[index]) * pow(1 - progress, 3)
    }
    func show(_ shift: ChatShift?, count: Int, canvas: BoardCanvas) {
        let next = (0..<count).map { CGFloat(shift?.offset($0) ?? 0) * 59 }
        guard next != goal else { return }
        let current = (0..<count).map { offset($0) }
        start = current
        goal = next
        timer?.invalidate()
        canvas.needsDisplay = true
        if NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
            start = next
            return
        }
        began = ProcessInfo.processInfo.systemUptime
        let clock = Timer(timeInterval: 1/60, repeats: true) { [weak self, weak canvas] clock in
            MainActor.assumeIsolated {
                guard let self, let canvas else { clock.invalidate(); return }
                canvas.needsDisplay = true
                if self.progress >= 1 { clock.invalidate() }
            }
        }
        timer = clock
        RunLoop.main.add(clock, forMode: .common)
    }
    func clear() {
        timer?.invalidate()
        goal = []
        start = []
    }
}
