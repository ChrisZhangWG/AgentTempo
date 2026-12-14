// Run from migration/rust. No state writes or session contents on stdout.
// Compare a shadow binary with the installed service before future upgrades.
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {join} from 'node:path'
import {createInterface} from 'node:readline'
const installed='http://127.0.0.1:4319'
const child=spawn(join(process.env.CARGO_TARGET_DIR,'release/at-core'),['shadow'],{
  env:{...process.env,CODEX_EXECUTABLE:process.env.CODEX_EXECUTABLE||'/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex'},
  stdio:['ignore','pipe','inherit']
})
const exit=once(child,'exit')
const out=createInterface({input:child.stdout})
try{
 const [addr]=await Promise.race([once(out,'line'),exit.then(()=>{throw Error('Shadow failed to start')})])
 assert.match(addr,/^127\.0\.0\.1:\d+$/)
 const pair=async path=>Promise.all([installed,'http://'+addr].map(async base=>{
   const res=await fetch(base+'/api/'+path,{signal:AbortSignal.timeout(30000)})
   assert.equal(res.status,200)
   return res.json()
 }))
 const [a,b]=await pair('codex-sessions')
 assert.ok(a.sources.appServer.ok&&b.sources.appServer.ok)
 assert.ok(a.sources.remote.every(s=>s.ok))
 const identity=v=>v.threads.map(t=>[t.id,t.projectId,t.hostId,t.state,t.name])
 const {isDeepStrictEqual:eq}=await import('node:util')
 assert.ok(eq(identity(a),identity(b)),'Session identity, order or state changed')
 assert.ok(eq(a.projects,b.projects)&&eq(a.sources,b.sources),'Registry or source changed')
 for(const path of ['v1/core/state','v1/core/views/focus','codex-sessions?view=menu']){
   const [x,y]=await pair(path)
   assert.ok(path.endsWith('/state')?eq(x.state,y.state):eq(x,y),'Changed during comparison: '+path)
 }
 console.log('PASS current state, Focus, menu, projects',a.projects.length,'sessions',a.threads.length)
}finally{out.close();child.kill();await exit}
