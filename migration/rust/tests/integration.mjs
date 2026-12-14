import {DatabaseSync} from 'node:sqlite'
import {codexProjectSessions} from '../../../scripts/agenttempo-core/codex-project-sessions.mjs'
import {createCoreState} from '../../../scripts/agenttempo-core/schema.mjs'
import {CoreStore} from '../../../scripts/agenttempo-core/store.mjs'
import {focusView} from '../../../scripts/agenttempo-core/views.mjs'
import {appServerThreadSnapshot,mergeSources,codexProjectsFromState} from '../../../scripts/codex-session-adapter.mjs'
import {remoteCodexSnapshot} from '../../../scripts/agenttempo-core/remote-codex.mjs'
import {spawn} from 'node:child_process'
import {mkdtempSync,mkdirSync,writeFileSync,rmSync,readdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {once} from 'node:events'
import {createInterface} from 'node:readline'
import {randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'
const rootDir=mkdtempSync(join(tmpdir(),'at-store-'))
const src=join(rootDir,'.codex')
mkdirSync(join(src,'sessions'),{recursive:true})
const save=(key,data)=>writeFileSync(join(src,key+'.json'),JSON.stringify(data))
const hosts=['remote-ssh-discovered:test-one','remote-ssh-discovered:test-two']
const registry={'project-order':['z','x'],'local-projects':{x:{rootPaths:['/x']},z:{rootPaths:['/z'],name:'Work Z'}},'remote-projects':hosts.map((hostId,i)=>({hostId,id:'r'+i,remotePath:'D:/work'}))}
save('.codex-global-state',registry)
const app={ok:true,threads:['b','a','c','d','e','guardian','attached'].map((id,i)=>({id,name:'Session '+id,state:i===1?'waiting':'running',recencyAt:100-i}))}
app.threads[5].source={subagent:{other:'guardian'}}
app.threads[6].attachedThread=true
save('app',app)
const updates=Object.fromEntries(hosts.map((host,i)=>[host,[{id:i?'remote':'c',cwd:'D:/work',events:[{type:'task_complete',at:300}]}]]))
save('remote',updates)
const state=createCoreState()
state.workstreams.items=['x','z','deck','hidden'].map(id=>({id,title:'Project '+id,subtitle:''}))
state.overview.projectOrderIds=['z','deck','x','hidden']
state.overview.projectLanes.deck='on-deck'
state.overview.hiddenWorkstreamIds=['hidden']
state.memberships.primaryAssignments={a:'x',b:'x',c:'z',d:'x',e:'z',remote:'z'}
state.memberships.manual={a:['deck'],b:['hidden']}
state.overview.selectedThreads={z:['c','remote']}
state.overview.sessionOrderByWorkstream={x:['b','a','d']}
state.overview.pinnedSessionKeys={'x:a':true}
state.overview.dismissedThreads={x:['d']}
state.attention.archivedThreads={e:true}
writeFileSync(join(rootDir,'core-v1.json'),JSON.stringify(state))
const token=randomUUID()
const child=spawn(join(process.env.CARGO_TARGET_DIR,'release/at-core'),['serve-fixture',rootDir],{env:{...process.env,AT_TEST_TOKEN:token},stdio:['ignore','pipe','inherit']})
const timeout=setTimeout(()=>child.kill(),45000)
const headers={origin:'http://localhost:4319','x-agenttempo-core-token':token}
try{
 const addr=(await createInterface({input:child.stdout})[Symbol.asyncIterator]().next()).value
 assert.match(addr,/^127\.0\.0\.1:\d+$/)
 const req=(p,init={})=>fetch('http://'+addr+'/api/'+p,{headers,...init,signal:AbortSignal.timeout(5000)})
 const get=async p=>{const r=await req(p);assert.equal(r.status,200);return r.json()}
 const snapshot=await get('codex-sessions')
 const remote=await remoteCodexSnapshot({state:registry,cache:new Map(),readHost:async h=>updates[h]})
 const expected=JSON.parse(JSON.stringify([...mergeSources(app,{threads:[]}).filter(t=>t.id!=='c'),...remote.threads]))
 assert.deepEqual(snapshot.threads,expected)
 assert.deepEqual(snapshot.projects,codexProjectsFromState(registry))
 const focus=await get('v1/core/views/focus')
 assert.deepEqual(focus.projects,focusView(state,{threads:expected}))
 assert.deepEqual(focus.projects.map(p=>p.id),['z','x'])
 assert.deepEqual(focus.projects[1].sessions.map(s=>s.id),['a','b'])
 save('remote',{...updates,[hosts[0]]:'offline'})
 const menu=await get('codex-sessions?view=menu')
 assert.equal(menu.threads.find(t=>t.id==='c').state,'stale')
 assert.equal(menu.threads.find(t=>t.id==='remote').state,'completed')
 save('remote',updates)
 assert.equal((await get('codex-sessions')).threads.find(t=>t.id==='c').state,'completed')
 console.log('PASS Node comparison of multi-host snapshots, remote ownership, stale recovery, Focus, pinned and custom order')
 registry['local-projects'].x.name='Shared'
 registry['thread-project-assignments']={moved:{projectKind:'local',projectId:'x'},away:{projectKind:'local',projectId:'z'}}
 save('.codex-global-state',registry)
 const databasePath=join(src,'state_5.sqlite')
 const db=new DatabaseSync(databasePath)
 db.exec("CREATE TABLE projects(id,name);INSERT INTO projects VALUES('alias','Shared'),('z','Shared'); CREATE TABLE threads(id,name,title,preview,cwd,project_id,source,recency_at,attached_thread_parent_id,rollout_path,archived)")
 const insert=db.prepare("INSERT INTO threads VALUES(?,null,?,'sample',?,?,?,15,null,null,0)")
 for(const [k,p,cwd,source='cli'] of [['ok','x','/x'],['away','x','/x'],['moved','z','/z'],['valid','alias','/x/f'],['wrong','alias','/xx'],['internal','x','/x',JSON.stringify({subagent:{other:'guardian'}})],['different','z','/x']])insert.run(k,k,cwd,p,source)
 db.close()
 const list=await get('codex-project-sessions?projectId=x')
 assert.deepEqual(list.threads,await codexProjectSessions('x',{databasePath,statePath:join(src,'.codex-global-state.json')}))
 assert.deepEqual(list.threads.map(x=>x.id),['ok','moved','valid'])
 assert.equal((await get('codex-project-sessions?projectId=r0')).threads[0].hostId,hosts[0])
 console.log('PASS project picker, same-name roots, assignment overrides, internal filter, remote host')
 const receipts=join(rootDir,'session-launches')
 mkdirSync(receipts)
 const receipt=join(receipts,randomUUID()+'.json')
 writeFileSync(receipt,JSON.stringify({phase:'starting',threadId:'a',supersededThreadIds:['b']}))
 const draft=await get('codex-sessions')
 assert(!draft.threads.some(t=>['a','b'].includes(t.id)))
 rmSync(receipt)
 console.log('PASS skip failed unpublished drafts and superseded session IDs')
 const runtime={listed:[
   {id:'a',status:{type:'active',activeFlags:['waitingOnApproval']},recencyAt:210},
   {id:'b',status:{type:'active',activeFlags:['waitingOnUserInput']},recencyAt:200},
   {id:'c',status:{type:'active'},recencyAt:199},
   {id:'remote',status:{type:'idle'},recencyAt:198},
   {id:'extra',status:{type:'active'},preview:'working',recencyAt:195}
 ],retained:[{id:'d',status:{type:'idle'},recencyAt:150},{id:'e',status:{type:'notLoaded'},recencyAt:140}]}
 save('runtime',runtime)
 const collected=await get('codex-sessions')
 const mapped=[...runtime.listed,...runtime.retained].map(appServerThreadSnapshot)
 assert.deepEqual(collected.threads,JSON.parse(JSON.stringify([...mergeSources({threads:mapped},{threads:[]}).filter(t=>!['c','remote'].includes(t.id)),...remote.threads])))
 save('runtime',{offline:true})
 const failed=await get('codex-sessions')
 assert.equal(failed.sources.appServer.ok,false)
 assert.equal(failed.threads.length,2)
 rmSync(join(src,'runtime.json'))
 console.log('PASS read-only Codex protocol, out-of-order retained replies, runtime statuses, exit and remote fallback')
 assert.equal((await req('v1/core/state',{method:'OPTIONS'})).status,204)
 for(let i=0;i<200;i++){
   if(i%10===0){
     const stream=await req('page-presence?tabId=board')
     const reader=stream.body.getReader()
     assert.match(new TextDecoder().decode((await reader.read()).value),/event: ready/)
     await reader.cancel()
   }
   const r=await req('v1/core/thread-read-state',{method:'POST',body:JSON.stringify({mutationId:'m'+i,threadId:'a',unread:i%2===0,unreadSince:1000+i,completedAt:1000+i})})
   assert.equal(r.status,200);assert.equal((await r.json()).state.revision,i+1)
 }
 const latest=await new CoreStore({rootDir}).read()
 assert.equal(latest.revision,200)
 assert.equal(latest.attention.completionCursors.a,1199)
 assert.deepEqual(latest.overview,state.overview)
 assert.equal(readdirSync(join(rootDir,'backups')).length,10)
 assert.equal(readdirSync(join(rootDir,'checkpoints')).length,2)
 console.log('PASS 200 durable HTTP writes, 20 SSE detachments, bounded history and Node restart readback')
}finally{
 clearTimeout(timeout)
 if(child.exitCode===null&&!child.signalCode){const done=once(child,'exit');child.kill();await done}
 rmSync(rootDir,{recursive:true,force:true})
}
