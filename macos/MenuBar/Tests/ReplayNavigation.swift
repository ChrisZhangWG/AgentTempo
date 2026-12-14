import Foundation
@main struct Replay {
 static func main() throws {
    let text = try String(contentsOfFile:CommandLine.arguments[1],encoding:.utf8)
    let clock=ISO8601DateFormatter()
    clock.formatOptions=[.withInternetDateTime,.withFractionalSeconds]
    var parser=NavigationEvidence()
    var total=0, accepted=0, ids=Set<String>()
    for sub in text.split(separator:"\n") where sub.contains("name=thread_navigation ") || sub.contains("ownerRoutePath=") {
        let line=String(sub)
        guard let date=clock.date(from:String(line.prefix(24))) else {continue}
        if line.contains("name=thread_navigation "){total+=1}
        if case let .confirmed(visit)=parser.consume(line,now:date.addingTimeInterval(0.2)){
            accepted+=1
            ids.insert(visit.id)
        }
    }
    print("Navigation events",total,"matched pairs",accepted,"distinct IDs",ids.count)
 }
}
