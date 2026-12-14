import {mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {spawn,execFileSync} from 'node:child_process'
import {createInterface} from 'node:readline'
import {once} from 'node:events'
import {randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'
import {createCoreState} from '../../../scripts/agenttempo-core/schema.mjs'
const root=mkdtempSync(join(tmpdir(),'at-store-'))
writeFileSync(join(root,'core-v1.json'),JSON.stringify(createCoreState()))
const child=spawn(join(process.env.CARGO_TARGET_DIR,'release/at-core'),['serve-fixture',root],{env:{...process.env,AT_TEST_TOKEN:randomUUID()},stdio:['ignore','pipe','inherit']})
try{
 const addr=(await createInterface({input:child.stdout})[Symbol.asyncIterator]().next()).value
 assert.match(addr,/^127\.0\.0\.1:\d+$/)
 const measure=join(root,'tree')
 execFileSync('swiftc',['tree.swift','-o',measure])
 const get=async(path,init={})=>{
 const r=await fetch('http://'+addr+'/api/'+path,{headers:{origin:'http://127.0.0.1:4319'},signal:AbortSignal.timeout(3000),...init})
 assert.equal(r.status,200)
 await r.json()
 }
 for(let i=0;i<3;i++){
 const meter=spawn(measure,[String(child.pid)])
 let output=''
 meter.stdout.on('data',buf=>output+=buf)
 const done=once(meter,'close')
 await new Promise(r=>setTimeout(r,100))
 for(let j=0;j<3;j++){
 await get('jujian/status')
 await get('ai-session-search',{method:'POST',body:JSON.stringify({query:'demo'})})
 await get('v1/core/project-availability')
 }
 assert.equal((await done)[0],0)
 console.log(output.trim())
 }
}finally{
 if(child.exitCode===null&&!child.signalCode){const done=once(child,'exit');child.kill();await done}
 rmSync(root,{recursive:true,force:true})
}
