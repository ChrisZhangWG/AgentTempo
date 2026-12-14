import {spawn} from 'node:child_process'
import {mkdtempSync,rmSync,renameSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import assert from 'node:assert/strict'
import {createInterface} from 'node:readline'
import {once} from 'node:events'
import {setTimeout as delay} from 'node:timers/promises'
const dir=mkdtempSync(join(tmpdir(),'at-refresh-'))
const put=(folder,id)=>writeFileSync(join(folder,'rollout-a.jsonl'),JSON.stringify({type:'session_meta',payload:{id}})+'\n')
put(dir,'before')
const child=spawn(join(process.env.CARGO_TARGET_DIR,'release/at-core'),['watch',dir],{stdio:['ignore','pipe','inherit']})
const reader=createInterface({input:child.stdout})[Symbol.asyncIterator]()
const read=async()=>JSON.parse((await reader.next()).value)
const timeout=setTimeout(()=>child.kill(),6500)
try{
 assert.equal((await read()).id,'before')
 assert.equal((await read()).ready,true)
 renameSync(dir,dir+'-away')
 await delay(1200)
 put(dir+'-away','returned')
 renameSync(dir+'-away',dir)
 assert.equal((await read()).id,'returned')
 console.log('PASS source disappearance and recovery without false deletion')
}finally{
 clearTimeout(timeout);const exit=once(child,'exit');child.kill()
 if(child.exitCode===null && !child.signalCode)await exit
 for(const x of [dir,dir+'-away'])rmSync(x,{recursive:true,force:true})
}
