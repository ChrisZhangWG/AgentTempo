// Run with node Tests/completion.mjs /path/to/at-core. No live state or UI.
import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {once} from 'node:events'
import {randomUUID} from 'node:crypto'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import {readFileSync,writeFileSync,appendFileSync,mkdtempSync,mkdirSync,rmSync} from 'node:fs'
import assert from 'node:assert/strict'
import {createCoreState} from '../../../scripts/agenttempo-core/schema.mjs'
const root=mkdtempSync(join(tmpdir(),'at-store-')),file=join(root,'core-v1.json')
const id=randomUUID(),dir=join(root,'.codex','sessions'),log=join(dir,'rollout-'+id+'.jsonl')
const token=randomUUID(),s=createCoreState()
s.workstreams.items=[{id:'p',title:'Project',subtitle:''}]
s.overview.projectOrderIds=['p'];s.overview.pinnedWorkstreamIds=['p'];s.overview.selectedThreads={p:[id]}
s.memberships.primaryAssignments[id]='p'
const read=()=>JSON.parse(readFileSync(file))
const event=(type,at)=>appendFileSync(log,JSON.stringify({timestamp:new Date(at).toISOString(),type:'event_msg',payload:{type}})+'\n')
let proc,base
async function start(){
 proc=spawn(process.argv[2],['serve-fixture',root],{env:{...process.env,AT_TEST_TOKEN:token},stdio:['ignore','pipe','inherit']})
 const addr=(await createInterface({input:proc.stdout})[Symbol.asyncIterator]().next()).value
 assert.match(addr,/^127\.0\.0\.1:\d+$/);assert(!addr.endsWith(':4319'))
 base='http://'+addr+'/api/v1/core/'
}
async function stop(){const done=once(proc,'exit');proc.kill();await done;proc=null}
async function post(body,state=false){
 const r=await fetch(base+(state?'state':'thread-read-state'),{method:state?'PUT':'POST',headers:{Origin:'http://127.0.0.1:4319','Content-Type':'application/json','X-AgentTempo-Core-Token':token,'If-Match':'"core-'+read().revision+'"'},body:JSON.stringify({mutationId:randomUUID(),threadId:id,...body})})
 assert.equal(r.status,200)
}
async function check(at){
 for(let n=0;n<100;n++){
   const a=read().attention
   if(a.completionCursors[id]===at){assert.equal(a.unreadSince[id],at);return}
   await sleep(50)
 }
 assert.fail('completion was not persisted')
}
try{
 mkdirSync(dir,{recursive:true});writeFileSync(file,JSON.stringify(s))
 writeFileSync(log,JSON.stringify({type:'session_meta',payload:{id}})+'\n')
 event('task_complete',Date.now()-86400000)
 await start();assert.deepEqual(read(),s)
 await sleep(30);const t=Date.now()
 event('task_started',t-10);event('task_complete',t);await check(t)
 assert.equal(read().revision,s.revision+1)
 console.log('PASS historical baseline and atomic background completion without any window')
 await post({unread:false,completedAt:t});const manual=read()
 assert(!manual.attention.unreadSince[id])
 event('task_complete',t);await sleep(300);await stop();await start();assert.deepEqual(read(),manual)
 console.log('PASS manual read survives duplicate and restart')
 await stop();const u=Date.now()
 event('task_started',u-1);event('task_complete',u)
 await start();await check(u)
 await post({unread:false,completedAt:t});await check(u)
 await post({state:{...manual,revision:read().revision}},true);await check(u)
 await stop();await start();await check(u)
 assert.deepEqual(read().overview,s.overview)
 console.log('PASS offline catch-up, stale read, full-board save, restart and layout')
}finally{if(proc&&proc.exitCode===null)await stop();rmSync(root,{recursive:true,force:true})}
