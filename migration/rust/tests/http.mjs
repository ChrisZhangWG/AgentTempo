import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {createInterface} from 'node:readline'
import {Readable} from 'node:stream'
import {utimesSync,mkdirSync,mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'
import {createCoreState} from '../../../scripts/agenttempo-core/schema.mjs'
import {CoreStore} from '../../../scripts/agenttempo-core/store.mjs'
const rootDir=mkdtempSync(join(tmpdir(),'at-store-'))
const state=createCoreState()
state.workstreams.items=[{id:'p',title:'Project',subtitle:''}]
writeFileSync(join(rootDir,'core-v1.json'),JSON.stringify(state))
const sessions=join(rootDir,'.codex','sessions')
mkdirSync(sessions,{recursive:true})
const ids=Array.from({length:101},()=>randomUUID())
for(const [index,id] of ids.entries()){
 const path=join(sessions,'rollout-'+id+'.jsonl')
 writeFileSync(path,JSON.stringify({type:'session_meta',payload:{id}})+'\n')
 utimesSync(path,1700000000+index,1700000000+index)
}
const token=randomUUID()
const child=spawn(join(process.env.CARGO_TARGET_DIR,'release/at-core'),['serve-fixture',rootDir],{
 env:{...process.env,AT_TEST_TOKEN:token},stdio:['ignore','pipe','inherit']})
const timeout=setTimeout(()=>child.kill(),12000)
const abort=new AbortController()
try{
 const addr=(await createInterface({input:child.stdout})[Symbol.asyncIterator]().next()).value
 assert.match(addr,/^127\.0\.0\.1:\d+$/)
 const request=(route,init={})=>fetch('http://'+addr+'/api/v1/core/'+route,{signal:abort.signal,...init})
 const sessionsFor=async suffix=>(await (await fetch('http://'+addr+'/api/codex-sessions'+suffix)).json()).threads
 assert.equal((await sessionsFor('')).length,100)
 assert.equal((await sessionsFor('?retain='+ids[0])).length,101)
 assert.equal((await sessionsFor('')).length,100)
 const get=await request('state')
 assert.equal(get.headers.get('etag'),'"core-0"')
 assert.deepEqual(await get.json(),{state,writeToken:token,degraded:null})
 const headers={origin:'http://127.0.0.1:4319','x-agenttempo-core-token':token,'if-match':'"core-0"'}
 const stream=await request('events',{headers})
 const lines=createInterface({input:Readable.fromWeb(stream.body)})[Symbol.asyncIterator]()
 const line=async()=>(await lines.next()).value
 assert.equal(await line(),'event: ready')
 assert.equal(await line(),'data: connected')
 assert.equal(await line(),'')
 async function event(rev){
   assert.equal(await line(),'event: state')
   const data=JSON.parse((await line()).slice(6))
   assert.equal(data.revision,rev)
   assert.equal(await line(),'')
 }
 state.memberships.primaryAssignments[ids[0]]='p'
 state.overview.cabinetWorkstreamIds=['p']
 const put=(override={})=>request('state',{method:'PUT',headers:{...headers,...override},body:JSON.stringify({state,mutationId:'cabinet'})})
 for(const h of [{origin:'https://example.invalid'},{'x-agenttempo-core-token':'bad'}])assert.equal((await put(h)).status,403)
 const results=await Promise.all([put(),put()])
 assert.deepEqual(results.map(r=>r.status).sort(),[200,409])
 const bodies=await Promise.all(results.map(r=>r.json()))
 assert.deepEqual(bodies[0].state,bodies[1].state)
 assert.equal(bodies[0].state.revision,1)
 await event(1)
 assert.equal((await sessionsFor('')).length,101)
 console.log('PASS explicit retain, immediate durable membership beyond 100, no request leakage')
 const post=(route,body)=>request(route,{method:'POST',headers,body:JSON.stringify({...body,mutationId:'mutation'})})
 const read=await post('thread-read-state',{unread:true,threadId:'a'})
 assert.equal(read.status,200)
 assert((await read.json()).state.attention.unreadSince.a>0)
 await event(2)
 const show=await post('overview-dismissals',{workstreamId:'p',threadId:'a',showOnBoard:true})
 assert.equal(show.status,200)
 const saved=(await show.json()).state
 await event(3)
 assert.deepEqual(await new CoreStore({rootDir}).read(),saved)
 assert.deepEqual(saved.overview.cabinetWorkstreamIds,['p'])
 const legacy={'hwm.workstreams.v1':JSON.stringify([{id:'old',title:'Old'}]),'hwm.overview-project-lanes.v1':JSON.stringify({old:'onDeck'})}
 const migrate=async()=>{const res=await post('migrations/local-storage',{legacy});assert.equal(res.status,200);return res.json()}
 const existing=await migrate()
 assert.equal(existing.reason,'core-exists');assert.deepEqual(existing.state,saved)
 // Start a separate empty fixture generation. The server reads from disk per request.
 writeFileSync(join(rootDir,'core-v1.json'),JSON.stringify(createCoreState()))
 const imported=await migrate()
 assert.equal(imported.imported,true)
 assert.equal(imported.state.overview.projectLanes.old,'on-deck')
 const retry=await migrate()
 assert.equal(retry.reason,'already-migrated');assert.deepEqual(retry.state,imported.state)
 console.log('PASS legacy import, old lane normalization, duplicate import and existing state protection')
 console.log('PASS Rust loopback HTTP + SSE, ready + 3 events, ETag, origins, token, 200/409 race and Node readback')
}finally{
 abort.abort()
 clearTimeout(timeout)
 if(child.exitCode===null&&!child.signalCode){const exit=once(child,'exit');child.kill();await exit}
 rmSync(rootDir,{recursive:true,force:true})
}
