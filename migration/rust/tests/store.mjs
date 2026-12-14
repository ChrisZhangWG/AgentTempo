import {CoreStore} from '../../../scripts/agenttempo-core/store.mjs'
import {createCoreState} from '../../../scripts/agenttempo-core/schema.mjs'
import {mkdtempSync,writeFileSync,readFileSync,rmSync,statSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {spawn,spawnSync} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'
const dir=()=>mkdtempSync(join(tmpdir(),'at-store-'))
const reference=dir(),fixture=dir(),file=join(fixture,'core-v1.json')
let clock=1700000000000
const now=()=>new Date(clock).toISOString()
const store=rootDir=>new CoreStore({rootDir,now})
const node=store(reference)
const token=randomUUID()
const bin=join(process.env.CARGO_TARGET_DIR,'release/at-core')
const args=['store-fixture',fixture],env={...process.env,AT_TEST_TOKEN:token}
const request=(op,body,overrides={})=>JSON.stringify({op,token,now:now(),origin:'http://127.0.0.1:4319',body:{mutationId:'test',...body},ifMatch:'"core-'+body.state?.revision+'"',...overrides})
function run(input,status=0){
 const r=spawnSync(bin,args,{input,env,encoding:'utf8',timeout:3000})
 assert.equal(r.status,status,r.stderr)
 if(!status)return JSON.parse(r.stdout)
}
try{
 const s=createCoreState(now())
 s.workstreams.items=['p','q'].map(id=>({id,title:id,subtitle:''}))
 s.memberships.primaryAssignments.a='p'
 s.overview.selectedThreads.p=['a','b']
 s.overview.projectOrderIds=['p','q']
 s.overview.sessionOrderByWorkstream.p=['a','b']
 s.timeline.tasks=[{id:'task',workstreamId:'p',sessionIds:['a'],completed:false,title:'测试'}]
 for(const root of [reference,fixture])writeFileSync(join(root,'core-v1.json'),JSON.stringify(s))
 let checks=0
 async function compare(op,body){
   clock+=1000
   const opts={...body,mutationId:'test',expectedRevision:body.state?.revision}
   const expected=await ({
     state:()=>node.replace(body.state,opts),
     'overview-dismissals':()=>node.setOverviewDismissal(body.workstreamId,body.threadId,opts),
     'session-moves':()=>node.moveSession(body.threadId,body.sourceId,body.targetId,opts),
     'thread-read-state':()=>node.setThreadUnread(body.threadId,opts)
   })[op]()
   const actual=run(request(op,body))
   assert.equal(actual.status,200)
   assert.deepEqual(actual.state,expected)
   assert.deepEqual(actual.event,{type:'state',revision:expected.revision,updatedAt:expected.updatedAt})
   assert.deepEqual(await store(fixture).read(),expected)
   checks++
 }
 const update=async patch=>{const state=await node.read();Object.assign(state.overview,patch);await compare('state',{state})}
 await update({pinnedSessionKeys:{'p:a':true},projectOrderIds:['q','p'],cabinetWorkstreamIds:['q'],sessionOrderByWorkstream:{p:['b','a']}})
 const legacy=await node.read()
 delete legacy.overview.pinnedSessionKeys
 delete legacy.overview.cabinetWorkstreamIds
 await compare('state',{state:legacy})
 await update({cabinetWorkstreamIds:[]})
 const stale=await node.read()
 await compare('overview-dismissals',{workstreamId:'p',threadId:'a',dismissed:true})
 stale.revision++
 await compare('state',{state:stale})
 await compare('overview-dismissals',{workstreamId:'p',threadId:'a',showOnBoard:true})
 for(let i=0;i<2;i++)await compare('session-moves',{threadId:'a',sourceId:'p',targetId:'q'})
 await compare('thread-read-state',{threadId:'a',unread:true,unreadSince:100})
 for(const completedAt of [350,200])await compare('thread-read-state',{threadId:'a',unread:false,completedAt})
 const state=await node.read()
 state.overview.projectRailHidden=true
 for(const options of [{origin:'https://example.invalid'},{token:''},{origin:null}])assert.equal(run(request('state',{state},options)).status,403)
 assert.equal(run(request('state',{state:{}},{ifMatch:'"core-'+state.revision+'"'})).status,400)
 const before=readFileSync(file)
 run(request('state',{state},{crash:true}),75)
 assert.deepEqual(readFileSync(file),before)
 const concurrent=()=>new Promise((resolve,reject)=>{
   const child=spawn(bin,args,{env,timeout:4000})
   let text=''
   child.stdout.on('data',x=>text+=x)
   child.once('close',code=>code?reject(Error('writer failed '+code)):resolve(JSON.parse(text)))
   child.stdin.end(request('state',{state}))
 })
 const writes=await Promise.all(Array.from({length:8},concurrent))
 assert.equal(writes.filter(r=>r.status===200).length,1)
 assert.equal(writes.filter(r=>r.status===409).length,7)
 const saved=writes.find(r=>r.status===200).state
 assert.equal(saved.revision,state.revision+1)
 assert.equal(statSync(file).mode&0o777,0o600)
 const older=store(fixture)
 assert.deepEqual(await older.read(),saved)
 clock+=1000
 const returned=await older.setThreadUnread('b',{unread:true,unreadSince:900,mutationId:'rollback'})
 clock+=1000
 const latest=run(request('thread-read-state',{threadId:'a',unread:true,unreadSince:999})).state
 assert.equal(latest.revision,returned.revision+1)
 assert.equal(latest.attention.unreadSince.b,900)
 assert.deepEqual(await store(fixture).read(),latest)
 writeFileSync(file,'{')
 run(request('state',{state}),1)
 assert.equal(readFileSync(file,'utf8'),'{')
 assert.deepEqual(await store(fixture).read(),returned)
 console.log('PASS',checks,'Node/Rust mutations, auth, invalid documents, interrupted write, 1 commit + 7 conflicts, Node rollback, backup recovery')
}finally{for(const p of [fixture,reference])rmSync(p,{recursive:true,force:true})}
