// macOS, read-only. Pass the sample duration in seconds followed by one or more stable PIDs.
// Fail if a measured process exits or its PID gets reused. No session contents are read.
import Darwin
import Foundation

struct Sample {
    let started: UInt64
    let footprint: UInt64
    let cpu: UInt64

    init(_ pid: Int32) {
        var info = rusage_info_v2()
        let status = withUnsafeMutablePointer(to: &info) {
            $0.withMemoryRebound(to: rusage_info_t?.self, capacity: 1) {
                proc_pid_rusage(pid, RUSAGE_INFO_V2, $0)
            }
        }
        guard status == 0 else { fail("Cannot sample PID \(pid)") }
        started = info.ri_proc_start_abstime
        footprint = info.ri_phys_footprint
        cpu = info.ri_user_time + info.ri_system_time
    }
}
func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(1)
}

let args = CommandLine.arguments
guard args.count >= 3, let seconds = Int(args[1]), (1...3600).contains(seconds) else {
    fail("Usage: swift measure.swift SECONDS PID [PID ...]")
}
let pids = args.dropFirst(2).compactMap { Int32($0) }
guard pids.count == args.count - 2, Set(pids).count == pids.count, pids.allSatisfy({ $0 > 0 }) else {
    fail("Expected distinct positive PIDs")
}
let start = DispatchTime.now().uptimeNanoseconds
let first = pids.map(Sample.init)
var last = first
var memory = [Double]()
for i in 0...seconds {
    if i > 0 {
        sleep(1)
        last = pids.map(Sample.init)
        guard last.map(\.started) == first.map(\.started) else { fail("PID changed during sample") }
    }
    memory.append(Double(last.reduce(0) { $0 + $1.footprint }) / 1048576)
}
let elapsed = Double(DispatchTime.now().uptimeNanoseconds - start) / 1e9
// Darwin rusage CPU times use Mach ticks, which differ from ns on Apple Silicon.
var timebase = mach_timebase_info_data_t()
guard mach_timebase_info(&timebase) == KERN_SUCCESS else { fail("Cannot read Mach timebase") }
let ticks = zip(first,last).reduce(UInt64(0)) { $0 + ($1.1.cpu - $1.0.cpu) }
let cpu = Double(ticks) * Double(timebase.numer) / Double(timebase.denom) / 1e9
let sorted = memory.sorted()
let p95 = sorted[Int(ceil(Double(sorted.count) * 0.95)) - 1]
print("PIDs", pids, "samples", memory.count)
print(String(format:"elapsed %.2fs  CPU %.4fs  single-core %.3f%%",elapsed,cpu,100*cpu/elapsed))
print(String(format:"physical footprint MiB  mean %.2f  p95 %.2f  sampled max %.2f",memory.reduce(0,+)/Double(memory.count),p95,sorted.last!))
