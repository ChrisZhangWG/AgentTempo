import {mkdtempSync,writeFileSync,openSync,closeSync,writeSync,renameSync,rmSync,utimesSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {spawn,execFileSync} from 'node:child_process'
import {once} from 'node:events'
import {createInterface} from 'node:readline'
import assert from 'node:assert/strict'
const dir=mkdtempSync(join(tmpdir(),'at-failover-'))
const ids=Array.from({length:130},(_,i)=>'00000000-0000-0000-0000-'+String(i).padStart(12,'0'))
const paths=ids.map(id=>join(dir,'rollout-'+id+'.jsonl'))
const line=(id)=>JSON.stringify({type:'session_meta',payload:{id}})+'\n'
paths.forEach((p,i)=>{writeFileSync(p,line(ids[i]));utimesSync(p,1711000000+i,1711000000+i)})
const child=spawn(join(process.env.CARGO_TARGET_DIR,'release/at-core'),['watch',dir,...ids],{stdio:['ignore','pipe','inherit']})
const reader=createInterface({input:child.stdout})[Symbol.asyncIterator]()
const read=async()=>JSON.parse((await reader.next()).value)
const timeout=setTimeout(()=>child.kill(),76000)
try{
 for(let i=0;i<130;i++)await read()
 const ready=await read()
 assert.equal(ready.handles,129)
 const fd=openSync(paths[0],'a')
 const start=performance.now()
 writeSync(fd,JSON.stringify({type:'event_msg',timestamp:new Date().toISOString(),payload:{type:'task_started'}})+'\n')
 const event=await read()
 const elapsed=performance.now()-start
 closeSync(fd)
 assert.equal(event.id,ids[0]);assert.equal(event.state,'running')
 assert(elapsed>=57000 && elapsed<66000)
 console.log('PASS minute sweep of unwatched retained file',Math.round(elapsed),'ms')
 const count=()=>execFileSync('lsof',['-p',String(child.pid)],{encoding:'utf8'}).split('\n').filter(l=>l.includes('rollout-')).length
 for(let i=0;i<40;i++){
 writeFileSync(paths[129]+'.tmp',line('swap'+i));renameSync(paths[129]+'.tmp',paths[129])
 assert.equal((await read()).id,'swap'+i)
 }
 assert(count()<=128)
 console.log('PASS 40 file replacements, bounded descriptors',count())
}finally{
 clearTimeout(timeout);const exit=once(child,'exit');child.kill()
 if(child.exitCode===null && !child.signalCode)await exit
 rmSync(dir,{recursive:true,force:true})
}
