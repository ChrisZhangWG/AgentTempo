import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {createInterface} from 'node:readline'
const dir=process.env.V3
assert(dir)
const proc=spawn(join(process.env.CARGO_TARGET_DIR,'release/at-core'),['jujian-test'],{cwd:dir,env:{PATH:'/usr/bin:/bin'}})
const done=once(proc,'close')
try{
 const [address]=await once(createInterface({input:proc.stdout}),'line')
 assert.match(address,/^127\.0\.0\.1:\d+$/)
 const get=(p,opts)=>fetch('http://'+address+p,opts)
 assert.equal((await (await get('/api/health')).json()).app,'jujian')
 for(const p of ['index.html','favicon.svg','src/style.css',...['app','engine','corpus','pinyin','feedback','input-view','self-tools','storage'].map(s=>'src/'+s+'.js')]){
 const r=await get('/'+p);assert.equal(r.status,200)
 assert.deepEqual(Buffer.from(await r.arrayBuffer()),readFileSync(join(process.env.HOME,'Documents/DSH/New projects/typing-flow',p)))
 assert.match(r.headers.get('content-security-policy'),/4319/)
 }
 assert.equal((await get('/server.mjs')).status,404)
 assert.equal((await get('/',{method:'POST'})).status,405)
 console.log('PASS isolated Jujian health, 11 unmodified files, CSP and allowed paths')
}finally{proc.kill();await done}
