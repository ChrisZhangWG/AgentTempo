// Short diagnostic only. Sample the named test server and its transient
// descendants together, excluding this observer and the client workload.
import Darwin
import Foundation
func footprint(_ pid:Int32) -> UInt64 {
    var info = rusage_info_v2()
    let rc = withUnsafeMutablePointer(to:&info) {
        $0.withMemoryRebound(to:rusage_info_t?.self,capacity:1) {
            proc_pid_rusage(pid, RUSAGE_INFO_V2, $0)
        }
    }
    return rc == 0 ? info.ri_phys_footprint : 0
}
func tree(_ pid:Int32, _ depth:Int = 0) -> UInt64 {
    var total = footprint(pid)
    if depth >= 4 || total == 0 { return total }
    var children = [Int32](repeating:0,count:32)
    let n = children.withUnsafeMutableBytes { proc_listchildpids(pid,$0.baseAddress,Int32($0.count)) }
    if n > 0 {
        for child in children where child > 0 { total += tree(child,depth+1) }
    }
    return total
}
guard CommandLine.arguments.count == 2, let pid=Int32(CommandLine.arguments[1]), pid>1 else {exit(1)}
var peak:UInt64=0
var count=0
let start=DispatchTime.now().uptimeNanoseconds
while DispatchTime.now().uptimeNanoseconds-start < 3_000_000_000 {
    peak=max(peak,tree(pid))
    count+=1
    usleep(5000)
}
print(String(format:"samples %d, process tree sampled max %.2f MiB, final main %.2f MiB",count,Double(peak)/1048576,Double(footprint(pid))/1048576))
