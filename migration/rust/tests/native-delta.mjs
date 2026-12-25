import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {createInterface} from 'node:readline'
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'
import {createCoreState} from '../../../scripts/agenttempo-core/schema.mjs'
const root=mkdtempSync(join(tmpdir(),'at-store-'))
const base=join(root,'.codex')
mkdirSync(join(base,'sessions'),{recursive:true})
const state=createCoreState()
const save=()=>writeFileSync(join(root,'core-v1.json'),JSON.stringify(state))
save()
const a={id:randomUUID(),name:'One',state:'running',latestMessageAt:123,cwd:'/P',projectId:'p'}
const b={id:randomUUID(),name:'Two',state:'completed'}
const data=threads=>writeFileSync(join(base,'app.json'),JSON.stringify({ok:true,threads}))
data([a,b])
let child,addr
async function start(){
 child=spawn(join(process.env.CARGO_TARGET_DIR,'release/at-core'),['serve-fixture',root],{env:{...process.env,AT_TEST_TOKEN:randomUUID()},stdio:['ignore','pipe','inherit']})
 addr=(await createInterface({input:child.stdout})[Symbol.asyncIterator]().next()).value
 assert.match(addr,/^127\.0\.0\.1:\d+$/)
}
async function stop(){if(child?.exitCode===null){child.kill();await once(child,'exit')}}
async function get(key=''){
 const res=await fetch('http://'+addr+'/api/codex-sessions?view=native&since='+key)
 assert.equal(res.status,200)
 return res.json()
}
try {
 await start()
 const all=await get()
 assert(!all.delta && all.state && all.threads.length===2)
 assert(!all.writeToken)
 const same=await get(all.baseline)
 assert(same.delta && !same.state && !same.threads.length && !same.removed.length)
 data([{...a,state:'completed'}])
 const diff=await get(all.baseline)
 assert(diff.delta && !diff.state)
 assert.deepEqual(diff.threads,[{...a,state:'completed'}])
 assert.deepEqual(diff.removed,[b.id])
 assert(!(await get(all.baseline)).delta)
 state.revision++;save()
 const updated=await get(diff.baseline)
 assert(updated.delta && updated.state && !updated.threads.length)
 await stop();await start()
 assert(!(await get(updated.baseline)).delta)
 console.log('PASS native full, unchanged, changed, deleted, stale, state-only and restart')
}finally{await stop();rmSync(root,{recursive:true,force:true})}
