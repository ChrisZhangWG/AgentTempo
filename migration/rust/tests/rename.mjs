import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {createInterface} from 'node:readline'
import {mkdtempSync,mkdirSync,writeFileSync,appendFileSync,renameSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'
import {createCoreState} from '../../../scripts/agenttempo-core/schema.mjs'

const root=mkdtempSync(join(tmpdir(),'at-store-')),base=join(root,'.codex')
const index=join(base,'session_index.jsonl'),id=randomUUID()
const name=thread_name=>JSON.stringify({id,thread_name,updated_at:new Date().toISOString()})+'\n'
let child
try {
 mkdirSync(join(base,'sessions'),{recursive:true})
 writeFileSync(join(root,'core-v1.json'),JSON.stringify(createCoreState()))
 writeFileSync(join(base,'app.json'),JSON.stringify({ok:true,threads:[{id,name:'New session',state:'completed'}]}))
 writeFileSync(index,name('New session'))
 child=spawn(join(process.env.CARGO_TARGET_DIR,'release/at-core'),['serve-fixture',root],{env:{...process.env,AT_TEST_TOKEN:randomUUID()},stdio:['ignore','pipe','inherit']})
 const addr=(await createInterface({input:child.stdout})[Symbol.asyncIterator]().next()).value
 assert.match(addr,/^127\.0\.0\.1:\d+$/)
 const request=async view=>(await fetch('http://'+addr+'/api/codex-sessions?view='+view)).json()
 let baseline=''
 async function expect(title) {
  const start=performance.now()
  while(performance.now()-start<3000){
   const m=await request('menu')
   if(m.threads.find(t=>t.id===id)?.name===title){
    const n=await request('native&since='+baseline)
    assert.equal(n.threads.find(t=>t.id===id)?.name,title)
    if(baseline)assert.equal(n.delta,true)
    baseline=n.baseline
    console.log('PASS',title,Math.round(performance.now()-start),'ms')
    return
   }
   await new Promise(r=>setTimeout(r,10))
  }
  assert.fail(title)
 }
 await expect('New session')
 const line=name('Language exchange 2')
 appendFileSync(index,line.slice(0,20))
 await new Promise(r=>setTimeout(r,50))
 assert.equal((await request('menu')).threads.find(t=>t.id===id)?.name,'New session')
 appendFileSync(index,line.slice(20))
 await expect('Language exchange 2')
 appendFileSync(index,name('第二次改名'))
 await expect('第二次改名')
 writeFileSync(index+'.tmp',name('Replaced'))
 renameSync(index+'.tmp',index)
 await expect('Replaced')
 appendFileSync(index,name('Final'))
 await expect('Final')
} finally {
 if(child && child.exitCode===null){child.kill();await once(child,'exit')}
 rmSync(root,{recursive:true,force:true})
}
