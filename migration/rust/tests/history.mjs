import {mkdtempSync,writeFileSync,readFileSync,readdirSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {spawn,execFileSync} from 'node:child_process'
import {createInterface} from 'node:readline'
import {once} from 'node:events'
import {randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'
import {createCoreState} from '../../../scripts/agenttempo-core/schema.mjs'
import {normalizeCoreState} from '../../../scripts/agenttempo-core/normalize.mjs'
const bin=join(process.env.CARGO_TARGET_DIR,'release/at-core')
const token=randomUUID(), env={...process.env,AT_TEST_TOKEN:token}
const dir=mkdtempSync(join(tmpdir(),'at-store-'))
const file=join(dir,'core-v1.json')
const origin='http://localhost:4319'
const day=i=>new Date(Date.UTC(2026,0,1+i)).toISOString()
let state=createCoreState(day(0))
function commit(candidate,i){
 const input=JSON.stringify({op:'state',now:day(i),token,origin,body:{state:candidate,mutationId:'test'},ifMatch:'"core-'+state.revision+'"'})
 const response=JSON.parse(execFileSync(bin,['store-fixture',dir],{env,input,timeout:4000}))
 assert.equal(response.status,200)
 return response.state
}
async function restart(check){
 const child=spawn(bin,['serve-fixture',dir],{env,stdio:['ignore','pipe','inherit']})
 const deadline=setTimeout(()=>child.kill(),6000)
 try{
 const addr=(await createInterface({input:child.stdout})[Symbol.asyncIterator]().next()).value
 assert.match(addr,/^127\.0\.0\.1:\d+$/)
 await check(init=>fetch('http://'+addr+'/api/v1/core/state',{...init,signal:AbortSignal.timeout(3000)}))
 }finally{
 clearTimeout(deadline)
 if(child.exitCode===null&&!child.signalCode){const done=once(child,'exit');child.kill();await done}
 }
}
try{
 writeFileSync(file,JSON.stringify(state))
 for(let i=1;i<=32;i++){
 const v=structuredClone(state)
 v.workstreams.items=[{id:' x ',title:'First'},{id:'y',title:'项目'+i},{id:'x',title:' Last '},{id:''},null]
 v.memberships.manual={z:[' b ', 'b',null,'a'],a:['a']}
 v.overview.projectOrderIds=['y','x','y','']
 v.overview.projectLanes={x:'focus',y:'on-deck',bad:'bad'}
 v.overview.pinnedSessionKeys={'x:a':true,'x:b':false}
 v.overview.sessionSortByWorkstream={x:'custom',y:'newest'}
 v.attention.unreadSince={a:'432',bad:-2}
 v.timeline.tasks=[{id:'one',workstreamId:'x',sessionIds:['a','a','b']}]
 v.notifications={mode:'bad',volume:i%2?'0.5':3}
 v.unknown='discard'
 const expected=normalizeCoreState(v)
 expected.updatedAt=day(i);expected.revision=i
 state=commit(v,i)
 assert.deepEqual(state,expected)
 assert.deepEqual(Object.keys(state.memberships.manual),['z','a'])
 }
 const backups=join(dir,'backups'), checkpoints=join(dir,'checkpoints')
 assert.equal(readdirSync(backups).length,10)
 for(const [prefix,count] of [['hourly-',24],['daily-',14]])assert.equal(readdirSync(checkpoints).filter(x=>x.startsWith(prefix)).length,count)
 const previous=JSON.parse(readFileSync(join(checkpoints,'daily-2026-02-02.json')))
 assert.equal(previous.revision,31)
 writeFileSync(file,'{broken')
 writeFileSync(join(backups,'core-v1.9999999999999.999.json'),'{}')
 await restart(async get=>{
 const r=await get();assert.equal(r.status,200)
 const b=await r.json()
 assert.equal(b.degraded.mode,'recovered-from-backup')
 assert.deepEqual(b.state,previous)
 })
 assert.equal(readFileSync(join(dir,readdirSync(dir).find(f=>f.startsWith('unreadable-'))),'utf8'),'{broken')
 assert.deepEqual(JSON.parse(readFileSync(file)),previous)
 rmSync(backups,{recursive:true});rmSync(checkpoints,{recursive:true})
 writeFileSync(file,'{lost')
 await restart(async get=>{
 for(const method of ['GET','PUT']){
 const res=await get({method,headers:{origin,'x-agenttempo-core-token':token}})
 assert.equal(res.status,503);assert.equal((await res.json()).readOnly,true)
 }
 })
 assert.equal(readFileSync(file,'utf8'),'{lost')
 console.log('PASS 32 days normalized state, 10/24/14 retention, Rust recovery, evidence preserved and fail-closed')
}finally{rmSync(dir,{recursive:true,force:true})}
