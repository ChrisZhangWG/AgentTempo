import {spawn,execFileSync} from 'node:child_process'
import {once} from 'node:events'
import {createInterface} from 'node:readline'
import {mkdtempSync,readFileSync,writeFileSync,rmSync,mkdirSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'
import {createCoreState} from '../../../scripts/agenttempo-core/schema.mjs'
import {CoreStore} from '../../../scripts/agenttempo-core/store.mjs'
const rootDir=mkdtempSync(join(tmpdir(),'at-store-'))
const swift=readFileSync('../../macos/MenuBar/Board.swift','utf8').split('@MainActor final class Model:')[0]
assert(swift.includes('final class Service')&&!swift.includes('let api = Service()'))
const state=createCoreState()
state.workstreams.items=['demo','empty'].map(id=>({id,title:id,subtitle:''}))
state.overview.projectOrderIds=['empty','demo']
state.overview.selectedThreads.demo=['chat']
state.memberships.primaryAssignments.chat='demo'
state.attention.unreadSince.chat=11
writeFileSync(join(rootDir,'core-v1.json'),JSON.stringify(state))
mkdirSync(join(rootDir,'.codex'))
writeFileSync(join(rootDir,'.codex/app.json'),JSON.stringify({ok:true,threads:[{id:'chat',name:'Test',state:'completed',latestTaskCompletedAt:42}]}))
const child=spawn(join(process.env.CARGO_TARGET_DIR,'release/at-core'),['serve-fixture',rootDir],{env:{...process.env,AT_TEST_TOKEN:randomUUID()},stdio:['ignore','pipe','inherit']})
try{
 const addr=(await createInterface({input:child.stdout})[Symbol.asyncIterator]().next()).value
 assert.match(addr,/^127\.0\.0\.1:\d+$/)
 const port=Number(addr.split(':')[1])
 assert(port>0&&port!==4319&&port!==3000)
 const probe=join(rootDir,'Client.swift')
 writeFileSync(probe,swift+`
@main struct Client {
 static func main() async throws {
    let service = Service(port: ${port})
    func board() async throws -> Board {
      let envelope = try await service.get("v1/core/state")
      let snapshot = try await service.get("codex-sessions?view=menu")
      return Board.parse(envelope["state"] as! Object, snapshot)
    }
    func check(_ condition:Bool) throws { if !condition { throw URLError(.badServerResponse) } }
    let initial = try await board()
    try check(initial.projects.map{$0.id} == ["empty","demo"])
    try check(initial.projects.last?.sessions.first?.state == "unread")
    try await service.change(.pin("demo","chat",true))
    try check(try await board().projects.last?.sessions.first?.pinned == true)
    try await service.change(.moveProject("empty",toDeck:true))
    let stored=try await board()
    try check(stored.projects.first?.deck == true && stored.projects.first?.matching("empty") != nil)
    try await service.change(.moveProject("empty",toDeck:false))
    try check(try await board().projects.first?.deck == false)
    try await service.change(.hide("chat",true))
    try check(try await board().projects.last?.sessions.isEmpty == true)
    try await service.change(.hide("chat",false))
    try await service.change(.read("chat",42))
    try await service.change(.pin("demo","chat",false))
    let restored=try await board()
    try check(restored.projects.last?.sessions.first?.state == "completed")
    try check(restored.projects.last?.sessions.first?.pinned == false)
 }
}
`)
 const binary=join(rootDir,'client')
 execFileSync('swiftc',['-parse-as-library',probe,'-o',binary],{timeout:30000})
 execFileSync(binary,[],{timeout:12000,cwd:rootDir})
 const saved=await new CoreStore({rootDir}).read()
 assert.equal(saved.revision,7)
 assert.deepEqual(saved.overview.projectOrderIds,state.overview.projectOrderIds)
 assert.equal(saved.attention.completionCursors.chat,42)
 console.log('PASS unchanged Swift Service and Board, pin/unpin, hide/restore, empty project On Deck/Focus, read and Node restart')
}finally{
 if(child.exitCode===null&&!child.signalCode){const done=once(child,'exit');child.kill();await done}
 rmSync(rootDir,{recursive:true,force:true})
}
