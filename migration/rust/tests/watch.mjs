import {spawn} from 'node:child_process'
import {mkdtempSync,rmSync,openSync,closeSync,writeSync,writeFileSync,renameSync,mkdirSync} from 'node:fs'
import {createInterface} from 'node:readline'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import assert from 'node:assert/strict'
import {once} from 'node:events'
const root=mkdtempSync(join(tmpdir(),'at-vnode-'))
const path=join(root,'rollout-demo.jsonl')
const fd=openSync(path,'a')
const child=spawn(join(process.env.CARGO_TARGET_DIR,'release/at-core'),['watch',root],{stdio:['ignore','pipe','inherit']})
const stream=createInterface({input:child.stdout})[Symbol.asyncIterator]()
const read=async()=>{
 const time=setTimeout(()=>child.kill(),4000)
 try{
 const {done,value}=await stream.next()
 assert(!done,'stream stopped or timed out')
 return JSON.parse(value)
 }finally{clearTimeout(time)}
}
let t=0
const line=(type,payload)=>JSON.stringify({timestamp:new Date(1750000000000+t++).toISOString(),type,payload})+'\n'
const results=[]
try{
 assert.equal((await read()).state,'stale')
 assert.equal((await read()).ready,true)
 for(let i=0;i<250;i++){
 const states=[
 ['running',line('response_item',{type:'message',role:'user',content:[{text:'job '+i}]})+line('event_msg',{type:'task_started'})],
 ['waiting',line('response_item',{type:'function_call',name:'request_permissions',call_id:'x'})],
 ['running',line('response_item',{type:'function_call_output',call_id:'x'})],
 ['completed',line('event_msg',{type:'task_complete'})]]
 for(const [state,record] of states){
 const start=performance.now()
 writeSync(fd,record)
 let now=await read()
 while(state==='running' && now.state==='completed')now=await read()
 assert.equal(now.state,state)
 assert.equal(now.currentTask,'job '+i)
 results.push(performance.now()-start)
 }}
 child.kill('SIGSTOP')
 await new Promise(r=>setTimeout(r,40))
 writeSync(fd,line('response_item',{type:'message',role:'user',content:[{text:'resume'}]})+line('event_msg',{type:'task_started'}))
 child.kill('SIGCONT')
 const woke=await read()
 assert.equal(woke.currentTask,'resume')
 assert.equal(woke.state,'running')
 const data=Array.from({length:1000},(_,i)=>line('response_item',{type:'message',role:'user',content:[{text:'burst '+i}]})).join('')
 writeSync(fd,data)
 assert.equal((await read()).currentTask,'burst 999')
 writeFileSync(path+'.tmp',line('session_meta',{id:'replacement'}))
 renameSync(path+'.tmp',path)
 assert.equal((await read()).id,'replacement')
 rmSync(path)
 assert.ok((await read()).removed)
 mkdirSync(join(root,'nested'))
 writeFileSync(join(root,'nested','rollout-new.jsonl'),line('session_meta',{id:'new'}))
 assert.equal((await read()).id,'new')
 for(let i=0;i<48;i++){
   const dir=join(root,'day-'+String(i).padStart(2,'0'))
   mkdirSync(dir)
   writeFileSync(join(dir,'rollout-test.jsonl'),line('session_meta',{id:'day-'+i}))
   assert.equal((await read()).id,'day-'+i)
 }
 console.log('PASS 48 immediate new-directory writes')
 results.sort((a,b)=>a-b)
 console.log('PASS',results.length,'acknowledged transitions, p95 ms',results[949], 'max',results.at(-1), 'burst converged, replacement, deletion, nested creation')
}finally{
 closeSync(fd)
 child.kill('SIGCONT')
 const exit=once(child,'exit')
 child.kill()
 if(child.exitCode===null && !child.signalCode)await exit
 rmSync(root,{recursive:true,force:true})
}
