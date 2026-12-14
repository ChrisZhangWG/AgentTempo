// Only compare warmed main processes. No real Codex, SSH, GUI or notifications.
import {referenceServer} from './reference.mjs'
import {execFileSync,spawn} from 'node:child_process'
import {once} from 'node:events'
import {createCoreState} from '../../../scripts/agenttempo-core/schema.mjs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {mkdirSync,writeFileSync,realpathSync,mkdtempSync,rmSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'
const temp=realpathSync(mkdtempSync(join(tmpdir(),'at-store-')))
const measure=join(temp,'measure')
const root=join(temp,'.codex/sessions',new Date().toISOString().slice(0,10).replaceAll('-','/'))
async function sample(mode){
 const child=mode==='node'?referenceServer(temp):spawn(join(process.env.CARGO_TARGET_DIR,'release/at-core'),['serve-fixture',temp],{env:{...process.env,AT_TEST_TOKEN:randomUUID()},stdio:['ignore','pipe','inherit']})
 try{
 const [line]=await once(child.stdout,'data',{signal:AbortSignal.timeout(10000)})
 const addr=line.toString().split('\n')[0].trim()
 const base='http://'+(mode==='node'?'127.0.0.1:':'')+addr
 const get=async()=>{const r=await fetch(base+'/api/codex-sessions?view=menu',{signal:AbortSignal.timeout(5000)});assert.equal(r.status,200);const b=await r.json();assert.equal(b.threads.length,100);assert(b.threads.every(t=>t.state==='completed'))}
 await get()
 const meter=spawn(measure,['2',String(child.pid)])
 let info=''
 meter.stdout.on('data',chunk=>info+=chunk)
 const done=once(meter,'close')
 await new Promise(r=>setTimeout(r,180))
 const times=[]
 for(let i=0;i<100;i++){
 const start=performance.now()
 await get()
 times.push(performance.now()-start)
 }
 assert.equal((await done)[0],0)
 assert(times.reduce((a,b)=>a+b)<1800)
 console.log(mode,'p95 ms',times.sort((a,b)=>a-b)[94].toFixed(3),info.trim().split('\n').slice(1).join(' '))
 }finally{
 if(child.exitCode===null&&!child.signalCode){const done=once(child,'exit');child.kill();await done}
 }
}
try{
 execFileSync('swiftc',['measure.swift','-o',measure])
 mkdirSync(root,{recursive:true})
 writeFileSync(join(temp,'.codex/.codex-global-state.json'),'{}')
 writeFileSync(join(temp,'core-v1.json'),JSON.stringify(createCoreState()))
 for(let i=0;i<100;i++){
 const id=randomUUID()
 writeFileSync(join(root,'rollout-'+id+'.jsonl'),[{type:'session_meta',payload:{id}},{type:'event_msg',timestamp:new Date().toISOString(),payload:{type:'task_complete'}}].map(x=>JSON.stringify(x)).join('\n')+'\n')
 }
 for(const mode of ['node','rust','rust','node','node','rust'])await sample(mode)
}finally{rmSync(temp,{recursive:true,force:true})}
