import {mkdtempSync,mkdirSync,writeFileSync,appendFileSync,rmSync,copyFileSync,readdirSync,realpathSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {zstdCompressSync} from 'node:zlib'
import {execFileSync} from 'node:child_process'
import assert from 'node:assert/strict'
import {searchSessionContent} from '../../../scripts/agenttempo-core/session-search.mjs'
import {previewIndexedSession} from '../../../scripts/agenttempo-core/session-index.mjs'
import {DatabaseSync} from 'node:sqlite'
const base=realpathSync(mkdtempSync(join(tmpdir(),'at-search-')))
const root=join(base,'active'),archive=join(base,'archive'),dir=join(base,'rust'),indexDirectory=join(base,'node')
for(const p of [root,archive,dir])mkdirSync(p)
const cli=(op,...args)=>JSON.parse(execFileSync(join(process.env.CARGO_TARGET_DIR,'release/at-core'),[op,dir,...args],{encoding:'utf8'}))
const id=n=>'11111111-2222-3333-4444-55555555555'+n
const file=n=>join(n===1?archive:root,'rollout-'+id(n)+'.jsonl'+(n===1?'.zst':''))
const msg=(text,role='user',channel='final')=>JSON.stringify({type:'response_item',payload:{type:'message',role,channel,content:[{text}]}})+'\n'
const opts={indexDirectory,additionalRoots:[archive],refreshIntervalMs:0}
let checks=0
async function compare(){
 for(const q of ['ICMC','退款','agenttempo verification','携程 退款 300多','andriomeld','支付','中文检索','ticket','秘密','replacement','美国航空公司','Q8 2026','needle','不存在']){
 cli('index',root,archive) // Match Node refreshIntervalMs=0 on every query.
 const expected=await searchSessionContent(root,q,opts)
 const actual=cli('search',q)
 assert.deepEqual(actual,expected.results,q);checks++
 }
}
try{
 writeFileSync(file(0),msg('## My request: 你好 携程 退款 368 ICMC')+msg('秘密','assistant','analysis')+msg('美国航空公司 ticket Trip.com','assistant')+msg('AgentTempo verification')+msg('answer '.repeat(320),'assistant')+msg('2026 中文检索')+msg('andromeld','assistant'))
 writeFileSync(file(1),zstdCompressSync(msg('支付 payment 385 退票')+msg('ICMC verification','assistant')))
 writeFileSync(file(3),msg('prefix '.repeat(70)+'😀 demo needle '+'测试😊'.repeat(1000)))
 writeFileSync(file(2),JSON.stringify({type:'session_meta',payload:{source:{subagent:{other:'guardian'}}}})+'\n'+msg('秘密'))
 await searchSessionContent(root,'ICMC',opts)
 const old=join(indexDirectory,readdirSync(indexDirectory).find(f=>f.endsWith('.sqlite')))
 const db=new DatabaseSync(old);db.exec('PRAGMA wal_checkpoint(TRUNCATE)');db.close()
 cli('index',root,archive);await compare()
 rmSync(dir,{recursive:true});mkdirSync(dir)
 copyFileSync(old,join(dir,'at-migration.sqlite'))
 const refresh=()=>cli('index',root,archive)
 refresh();await compare()
 assert.equal(refresh().bytes,0)
 for(const [n,q,anchor] of [[0,'verification',''],[0,'','…美国航空公司…'],[0,'',''],[1,'ICMC',''],[2,'',''],[3,'needle','']]){
 const got=cli('preview',id(n),q,anchor)
 const expected=await previewIndexedSession(root,id(n),{...opts,query:q,anchor})
 assert.deepEqual(got,expected);checks++
 }
 const part=msg('replacement')
 appendFileSync(file(0),part.slice(0,20));refresh();await compare()
 appendFileSync(file(0),part.slice(20));refresh();await compare()
 writeFileSync(file(1),zstdCompressSync(msg('replacement')));refresh();await compare()
 rmSync(file(0));refresh();await compare()
 rmSync(dir,{recursive:true});refresh();await compare()
 assert.equal(refresh().bytes,0)
 console.log('PASS',checks,'search and preview comparisons including SQLite reuse, zstd, partial append, removal, fresh build')
}finally{rmSync(base,{recursive:true,force:true})}
