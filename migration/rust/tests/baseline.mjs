import {referenceServer} from './reference.mjs'
import {realpathSync,appendFileSync,mkdtempSync, writeFileSync, mkdirSync, rmSync, readFileSync, statSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {createCoreState} from '../../../scripts/agenttempo-core/schema.mjs'
import {inspectRolloutCached} from '../../../scripts/codex-session-adapter.mjs'
const temp=realpathSync(mkdtempSync(join(tmpdir(),'at-store-')))
const id='aaaa1111-2222-3333-4444-555555555555'
const ts='2026-01-01T00:00:00.000Z'
const state=createCoreState(ts)
state.workstreams.items=[{id:'demo',title:'Demo',subtitle:''}]
state.overview.selectedThreads.demo=[id]
state.overview.projectOrderIds=['demo']
state.overview.projectLanes.demo='focus'
state.memberships.primaryAssignments[id]='demo'
const root=join(temp,'.codex/sessions/2026/01/01')
mkdirSync(root,{recursive:true})
const path=join(root,'rollout-'+id+'.jsonl')
writeFileSync(path,[{type:'session_meta',payload:{id}},{type:'event_msg',payload:{type:'task_complete'},timestamp:ts}].map(x=>JSON.stringify(x)).join('\n')+'\n')
writeFileSync(join(temp,'.codex/.codex-global-state.json'),'{}')
writeFileSync(join(temp,'core-v1.json'),JSON.stringify(state))
let child=referenceServer(temp)
try{
 const [data]=await once(child.stdout,'data',{signal:AbortSignal.timeout(5000)})
 const port=Number(data.toString().trim().split('\n')[0])
 assert(port>0 && port!==4319)
 const base='http://127.0.0.1:'+port
 const reference={}
 const spec={}
 for(const route of ['/health','/api/v1/core/state','/api/codex-sessions','/api/codex-sessions?view=menu','/api/v1/core/views/focus']){
   const response=await fetch(base+route,{signal:AbortSignal.timeout(5000)})
   assert.equal(response.status,200)
   const body=await response.json()
   if(body.threads)assert.equal(body.threads[0].state,'completed')
   reference[route]=body
   spec[route]={keys:Object.keys(body).sort(),thread:body.threads?Object.keys(body.threads[0]).sort():undefined}
 }
 const stream=await fetch(base+'/api/page-presence?tabId=menu-test',{signal:AbortSignal.timeout(3000)})
 const reader=stream.body.getReader()
 assert.match(new TextDecoder().decode((await reader.read()).value),/event: ready/)
 await reader.cancel()
 const json=JSON.stringify(spec,null,2)+'\n'
 if(process.argv.includes('--record'))writeFileSync('tests/contracts.json',json)
 else assert.equal(json,readFileSync('tests/contracts.json','utf8'))
 assert.equal((await inspectRolloutCached({path,...statSync(path)})).state,'completed')
 console.log('PASS Node fixture, 5 endpoint shapes, event stream')
 const closed=once(child,'exit')
 child.kill()
 await closed
 const token=crypto.randomUUID()
 child=spawn(join(process.env.CARGO_TARGET_DIR,'release/at-core'),['serve-fixture',temp],{env:{...process.env,AT_TEST_TOKEN:token},stdio:['ignore','pipe','inherit']})
 const [addr]=await once(child.stdout,'data',{signal:AbortSignal.timeout(5000)})
 const url='http://'+addr.toString().trim()
 for(const [route,expected] of Object.entries(reference)){
   const result=await fetch(url+route,{signal:AbortSignal.timeout(4000)})
   assert.equal(result.status,200)
   const actual=await result.json()
   for(const k of ['generatedAt','writeToken'])if(k in expected){assert(actual[k]);delete actual[k];delete expected[k]}
   assert.deepEqual(actual,expected,route)
 }
 const sub=await fetch(url+'/api/page-presence?tabId=menu-live',{signal:AbortSignal.timeout(6000)})
 const events=sub.body.getReader()
 const read=async()=>new TextDecoder().decode((await events.read()).value)
 assert.match(await read(),/event: ready/)
 for(const [type,status] of [['task_started','running'],['task_complete','completed']]){
   const user=type==='task_started'?JSON.stringify({type:'response_item',payload:{type:'message',role:'user',content:[{text:'start next'}]},timestamp:new Date().toISOString()})+'\n':''
   appendFileSync(path,user+JSON.stringify({type:'event_msg',payload:{type},timestamp:new Date().toISOString()})+'\n')
   assert.match(await read(),/event: sessions-changed/)
   const menu=await (await fetch(url+'/api/codex-sessions?view=menu')).json()
   assert.equal(menu.threads[0].state,status)
   const fast=await (await fetch(url+'/api/codex-sessions?priority=active')).json()
   assert.equal(fast.refresh.tier,'active-first')
   assert.equal(fast.refresh.priorityCount,status==='running'?1:0)
   assert.equal(fast.threads[0].state,status)
 }
 await events.cancel()
 console.log('PASS five HTTP response bodies excluding volatile fields, live write -> SSE -> menu')
}finally{
 child.kill()
 await once(child,'exit',{signal:AbortSignal.timeout(3000)}).catch(()=>child.kill('SIGKILL'))
 rmSync(temp,{recursive:true,force:true})
}
