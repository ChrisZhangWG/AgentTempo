import {spawn,execFileSync} from 'node:child_process'
import {once} from 'node:events'
import {createInterface} from 'node:readline'
import {mkdtempSync,mkdirSync,writeFileSync,appendFileSync,readFileSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'
import {createCoreState} from '../../../scripts/agenttempo-core/schema.mjs'
const root=mkdtempSync(join(tmpdir(),'at-store-')),base=join(root,'.codex'),dir=join(base,'sessions')
mkdirSync(dir,{recursive:true})
let child,addr,errors=''
const file=join(root,'core-v1.json')
const state=()=>JSON.parse(readFileSync(file))
const selected=()=>state().overview.selectedThreads
const start=async()=>{
 child=spawn(join(process.env.CARGO_TARGET_DIR,'release/at-core'),['serve-fixture',root],{env:{...process.env,AT_TEST_TOKEN:randomUUID()},stdio:['ignore','pipe','pipe']})
 child.stderr.on('data',chunk=>{errors+=chunk})
 addr=(await createInterface({input:child.stdout})[Symbol.asyncIterator]().next()).value
 assert.match(addr,/^127\.0\.0\.1:\d+$/)
}
const stop=async()=>{if(child && child.exitCode===null && !child.killed){child.kill();await once(child,'exit')}}
const wait=async f=>{for(let i=0;i<100;i++){if(f())return;await new Promise(r=>setTimeout(r,50))}assert.fail(String(f))}
const line=(type,payload,at=Date.now())=>JSON.stringify({timestamp:new Date(at).toISOString(),type,payload})+'\n'
const path=id=>join(dir,'rollout-'+id+'.jsonl')
const turn=(at)=>line('response_item',{type:'message',role:'user',content:[{text:'Hello'}]},at)
const add=(id,cwd,extra={},at)=>writeFileSync(path(id),line('session_meta',{id,cwd,source:'vscode',...extra})+turn(at))
const [past,fresh,mobile,hidden,internal,offline,archived,bound,unbound,retry,moved,blocked,trigger]=Array.from({length:13},()=>randomUUID())
try{
 const s=createCoreState()
 s.workstreams.items=[{id:'p',title:'P',subtitle:'/P'}]
 s.workstreams.projectRoots={p:'/P'}
 s.overview.projectOrderIds=['p']
 s.overview.selectedThreads={p:['original']}
 s.overview.sessionOrderByWorkstream={p:['original']}
 s.attention.hiddenThreads={[hidden]:true}
 s.attention.archivedThreads={[archived]:true,[bound]:true,[retry]:true,[moved]:true,[blocked]:true}
 s.memberships.manual={[bound]:['p'],[retry]:['p'],[moved]:['p'],[blocked]:['p']}
 s.memberships.primaryAssignments={[moved]:'p',[blocked]:'p'}
 s.overview.dismissedThreads={'codex-project-q':[moved],p:[blocked]}
 writeFileSync(file,JSON.stringify(s))
 execFileSync('sqlite3',[join(base,'.codex-global-state.sqlite'),`CREATE TABLE settings(key TEXT,value TEXT); INSERT INTO settings VALUES ('local-projects','{"q":{"rootPaths":["/Q"],"name":"Mobile"},"a":{"rootPaths":["/Shared"],"name":"A"},"b":{"rootPaths":["/Shared"],"name":"B"}}'),('thread-project-assignments','{"${mobile}":{"projectKind":"local","projectId":"q"}}');`])
 add(past,'/P',{},1000)
 add(archived,'/P',{},1000)
 await start()
 assert.deepEqual(selected(),{p:['original']})
 assert.equal(state().attention.archivedThreads[archived],true)
 add(internal,'/P',{attached_thread:true});add(hidden,'/P')
 add(fresh,'/P');await wait(()=>selected().p.includes(fresh))
 appendFileSync(path(archived),turn());await wait(()=>selected().p.includes(archived))
 assert.equal(state().attention.archivedThreads?.[archived],undefined)
 appendFileSync(path(past),turn());await wait(()=>selected().p.includes(past))
 add(mobile,'/P');await wait(()=>selected()['codex-project-q']?.includes(mobile))
 assert.equal(state().workstreams.items.at(-1).title,'Mobile')
 assert.deepEqual(selected().p,['original',fresh,archived,past])
 assert.deepEqual(state().overview.sessionOrderByWorkstream.p,selected().p)
 for(const suffix of ['','?view=menu']){
 const j=await (await fetch('http://'+addr+'/api/codex-sessions'+suffix)).json()
 assert(j.threads.some(t=>t.id===mobile))
 }
 await stop()
 // Re-archiving must survive restart until a genuinely newer user turn arrives.
 const rearchived=state();rearchived.attention.archivedThreads={...rearchived.attention.archivedThreads,[archived]:true};writeFileSync(file,JSON.stringify(rearchived))
 add(offline,'/Q')
 await start()
 await wait(()=>selected()['codex-project-q']?.includes(offline))
 assert.equal(state().attention.archivedThreads[archived],true)
 appendFileSync(path(archived),turn(Date.now()+5));await wait(()=>!state().attention.archivedThreads?.[archived])
 assert.deepEqual(selected()['codex-project-q'],[mobile,offline])
 assert.deepEqual(selected().p,['original',fresh,archived,past])
 add(bound,'/Shared');add(unbound,'/Shared')
 await wait(()=>state().attention.activationCursors?.[bound] && state().attention.activationCursors?.[unbound])
 assert.equal(state().attention.archivedThreads?.[bound],undefined)
 assert(selected().p.includes(bound))
 assert(!Object.values(selected()).some(ids=>ids.includes(unbound)))
 // A transient settings read error must not consume the archived turn.
 const sql=q=>execFileSync('sqlite3',[join(base,'.codex-global-state.sqlite'),q])
 sql(`UPDATE settings SET value=json_set(value,'$."${retry}"','broken') WHERE key='thread-project-assignments'`)
 add(retry,'/Shared',{},Date.now())
 add(trigger,'/P')
 await wait(()=>selected().p.includes(trigger))
 await wait(()=>errors.includes('Activation lookup deferred'))
 sql(`UPDATE settings SET value=json_remove(value,'$."${retry}"') WHERE key='thread-project-assignments'`)
 appendFileSync(path(trigger),turn())
 await wait(()=>selected().p.includes(retry))
 assert(!state().attention.archivedThreads?.[retry])
 add(moved,'/Shared');add(blocked,'/Shared')
 await wait(()=>state().attention.activationCursors?.[blocked] && state().attention.activationCursors?.[moved])
 assert(selected().p.includes(moved))
 assert(!selected()['codex-project-q'].includes(moved))
 assert(!selected().p.includes(blocked))
 assert(state().attention.archivedThreads[blocked])
 assert(!selected().p.includes(hidden) && !selected().p.includes(internal))
 const [created,forked,child,worker,system]=Array.from({length:5},()=>randomUUID())
 const launch=(id,meta)=>writeFileSync(path(id),line('session_meta',{id,cwd:'/P',source:'vscode',thread_source:'agent_created_thread',...meta}))
 const run=id=>appendFileSync(path(id),line('event_msg',{type:'task_started'})+line('response_item',{type:'message',role:'user',content:[{text:'environment'}],internal_chat_message_metadata_passthrough:{content_item_kinds:['environments.environment_context']}}))
 launch(created,{})
 await new Promise(r=>setTimeout(r,350))
 assert(!selected().p.includes(created))
 run(created)
 launch(forked,{thread_source:'agent_forked_thread'});run(forked)
 launch(child,{attached_thread:true});run(child)
 launch(worker,{source:{subagent:{thread_spawn:{parent_thread_id:created}}}});run(worker)
 launch(system,{thread_source:'automation'});run(system)
 await wait(()=>selected().p.includes(created)&&selected().p.includes(forked))
 for(const id of [child,worker,system]) assert(!selected().p.includes(id))
 const cursor=state().attention.activationCursors[created]
 await stop()
 const saved=state()
 saved.attention.archivedThreads[created]=true
 writeFileSync(file,JSON.stringify(saved))
 run(created)
 await start()
 assert.equal(state().attention.archivedThreads[created],true)
 assert.equal(state().attention.activationCursors[created],cursor)
 assert.equal(selected().p.filter(x=>x===forked).length,1)
 console.log('PASS delegated creation, split writes, fork, internal exclusion, archive and replay')
 const order=selected()
 await stop();await start()
 assert.deepEqual(selected(),order)
 console.log('PASS new chat, reactivation, project assignment, new card, order, internal/hidden, board/menu, offline and restart')
}finally{await stop();rmSync(root,{recursive:true,force:true})}
