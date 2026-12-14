import {mkdtempSync,mkdirSync,writeFileSync,openSync,closeSync,writeSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {Readable} from 'node:stream'
import {once} from 'node:events'
import {randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'
import {createCoreState} from '../../../scripts/agenttempo-core/schema.mjs'
const root=mkdtempSync(join(tmpdir(),'at-store-'))
const dir=join(root,'.codex/sessions')
mkdirSync(dir,{recursive:true})
const id=randomUUID()
const fd=openSync(join(dir,'rollout-'+id+'.jsonl'),'a')
writeSync(fd,JSON.stringify({type:'session_meta',payload:{id}})+'\n')
writeFileSync(join(root,'core-v1.json'),JSON.stringify(createCoreState()))
const child=spawn(join(process.env.CARGO_TARGET_DIR,'release/at-core'),['serve-fixture',root],{env:{...process.env,AT_TEST_TOKEN:randomUUID()},stdio:['ignore','pipe','inherit']})
const deadline=setTimeout(()=>child.kill(),45000)
try{
 const addr=(await createInterface({input:child.stdout})[Symbol.asyncIterator]().next()).value
 assert.match(addr,/^127\.0\.0\.1:\d+$/)
 const get=path=>fetch('http://'+addr+'/api/'+path)
 const stream=await get('page-presence?tabId=menu-latency')
 const lines=createInterface({input:Readable.fromWeb(stream.body)})[Symbol.asyncIterator]()
 async function event(name){
   for(;;){
     const {done,value}=await lines.next()
     assert(!done)
     if(value.startsWith('event: ')){assert.equal(value,'event: '+name);return}
   }
 }
 await event('ready')
 const times=[]
 let clock=Date.now()-30000
 const line=(type,payload)=>JSON.stringify({timestamp:new Date(clock++).toISOString(),type,payload})+'\n'
 for(let i=0;i<1000;i++){
   const record=i%2===0?line('response_item',{type:'message',role:'user',content:[{text:'task '+i}]})+line('event_msg',{type:'task_started'}):line('event_msg',{type:'task_complete'})
   const start=performance.now()
   writeSync(fd,record)
   await event('sessions-changed')
   const menu=await (await get('codex-sessions?view=menu')).json()
   times.push(performance.now()-start)
   assert.equal(menu.threads[0].state,i%2===0?'running':'completed')
   assert.equal(menu.threads[0].currentTask,'task '+(i-i%2))
 }
 times.sort((a,b)=>a-b)
 console.log('PASS 1000 file write -> SSE -> HTTP menu responses, p95',times[949].toFixed(3),'ms, max',times.at(-1).toFixed(3),'ms')
 // A running thread can emit many tool messages between lifecycle events.
 // Space the writes out so they can be processed individually.
 let wakes=0
 const pending=(async()=>{for(;;){const {value,done}=await lines.next();if(done)break;if(value==='event: sessions-changed')wakes++}})().catch(()=>{})
 writeSync(fd,line('response_item',{type:'message',role:'user',content:[{text:'noise test'}]})+line('event_msg',{type:'task_started'}))
 const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms))
 for(let i=0;i<100&&wakes===0;i++)await pause(10)
 assert.equal(wakes,1)
 for(let i=0;i<100;i++){
   writeSync(fd,line('response_item',{type:'function_call_output',call_id:'x'+i,output:'test'}))
   await pause(10)
 }
 writeSync(fd,line('event_msg',{type:'task_complete'}))
 await pause(150)
 assert.equal((await (await get('codex-sessions?view=menu')).json()).threads[0].state,'completed')
 console.log('Wakeups during start, 100 tool outputs and completion:',wakes)
 assert.equal(wakes,2)
}finally{
 clearTimeout(deadline)
 closeSync(fd)
 if(child.exitCode===null&&!child.signalCode){const done=once(child,'exit');child.kill();await done}
 rmSync(root,{recursive:true,force:true})
}
