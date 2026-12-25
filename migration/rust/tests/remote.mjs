import {execFileSync,spawn,spawnSync} from 'node:child_process'
import {once} from 'node:events'
import {createInterface} from 'node:readline'
import {mkdtempSync,mkdirSync,rmSync,readFileSync,writeFileSync,appendFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,dirname} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {remoteCodexSnapshot} from '../../../scripts/agenttempo-core/remote-codex.mjs'
import assert from 'node:assert/strict'
const bin=join(process.env.CARGO_TARGET_DIR,'release/at-core')
const hostId='remote-ssh-discovered:qa-host'
const state={'remote-projects':[{id:'r',hostId,remotePath:'D:/work'},{id:'sub',hostId,remotePath:'D:/work/deep'}],'thread-project-assignments':{local:{projectKind:'local'},moved:{projectId:'r',projectKind:'remote',hostId}}}
const other='remote-ssh-discovered:qa-other'
state['remote-projects'].push({id:'second',hostId:other,remotePath:'D:/work'})
const uuid='aaaaaaaa-1111-2222-3333-444444444444'
const row={id:uuid,cwd:'\\\\?\\D:\\work\\deep\\src',name:'Session',events:[{type:'task_complete',at:300}]}
const rows=[row,{...row,id:'local'},{...row,id:'moved',cwd:'C:/elsewhere'},{...row,id:'excluded',cwd:'D:/working'},{...row,id:'guardian',source:{subagent:{other:'guardian'}}},{...row,id:'branch',attached_thread_parent_id:'A'}]
const cache=new Map(),expected=[],frames=[]
for(const update of [rows,'offline',[{...row,mtimeMs:Date.now(),events:[{type:'task_started',at:400}]}]]){
 const updates={[hostId]:update,[other]:[row,{...row,id:'B',preview:''}]}
 frames.push({state,updates})
 const res=await remoteCodexSnapshot({cache,state,now:frames.length*30000,readHost:async host=>{if(host===other)return updates[other];if(typeof update==='string')throw Error(update);return update}})
 expected.push(JSON.parse(JSON.stringify(res)))
}
const got=execFileSync(bin,['remote-replay'],{input:frames.map(x=>JSON.stringify(x)).join('\n')+'\n',encoding:'utf8'}).trim().split('\n').map(x=>JSON.parse(x))
assert.deepEqual(got,expected)
const home=mkdtempSync(join(tmpdir(),'at-remote-'))
const env={HOME:home,PATH:home}
try{
 // Exercise the existing Swift URL builder without opening the app or a live chat.
 const swift=readFileSync('../../macos/NativeBoard/Board.swift','utf8').split('struct ProjectDevice:')[0]
 assert(swift.includes('struct Session:') && swift.includes('var link:'))
 const probe=join(home,'Link.swift')
 writeFileSync(probe,swift+`for host in CommandLine.arguments.dropFirst() {
   let session=Session(id:"${uuid}",name:"test",host:host,state:"completed",completed:0,task:"",pinned:false,unreadSince:nil)
   print(session.link!.absoluteString)
 }`)
 const hosts=got[0].threads.filter(t=>t.id===uuid).map(t=>t.hostId)
 assert.deepEqual(hosts,[hostId,other])
 const links=execFileSync('swift',[probe,...hosts],{encoding:'utf8'}).trim().split('\n')
 for(const [i,link] of links.entries()){
   const url=new URL(link)
   assert.equal(url.pathname,'/'+uuid)
   assert.equal(url.searchParams.get('hostId'),hosts[i])
 }
 console.log('PASS existing Swift session link, same UUID on two hosts')
 const root=join(home,'.codex','sessions')
 mkdirSync(root,{recursive:true})
 const path=join(root,'rollout-session.jsonl')
 const life=type=>JSON.stringify({type:'event_msg',payload:{type},timestamp:new Date().toISOString()})+'\n'
 writeFileSync(path,life('task_started'))
 const db=new DatabaseSync(join(home,'.codex','state_5.sqlite'))
 db.exec("CREATE TABLE threads(id,name,title,preview,cwd,project_id,source,recency_at,rollout_path,attached_thread_parent_id,archived)")
 db.prepare("INSERT INTO threads VALUES('A','demo',null,null,'D:/work','r','cli',1,?,null,0)").run(path)
 db.close()
 // PATH contains only this test double. Read a synthetic archive via the system SFTP server.
 writeFileSync(join(home,'ssh'),`#!/bin/sh
while [ "$1" != "--" ] && [ "$#" -gt 0 ]; do shift; done
[ "$2" = qa-host ] || exit 33
[ ! -f "$HOME/offline" ] || exit 1
cd "$HOME"
if [ "$3" = sftp ]; then exec /usr/libexec/sftp-server -R; fi
echo $$ > "$HOME/pid--e"
exec "${process.execPath}" -e 'const fs=require("fs");fs.watch(".codex/sessions",()=>console.log("changed")); console.log("ready");process.stdin.resume();process.stdin.on("end",()=>process.exit())'
`,{mode:0o700})
 const fetch=()=>JSON.parse(execFileSync(bin,['remote-fetch',hostId],{env,timeout:4000}))
 assert.equal(fetch()[0].events[0].type,'task_started')
 assert.notEqual(spawnSync(bin,['remote-fetch',hostId+';bad'],{env}).status,0)
 const child=spawn(bin,['remote-watch',hostId],{env,stdio:['ignore','pipe','inherit']})
 const timer=setTimeout(()=>child.kill(),5000)
 try{
 const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]()
 assert.equal((await lines.next()).value,'ready')
 appendFileSync(path,life('task_complete'))
 assert.equal((await lines.next()).value,'changed')
 assert.equal(fetch()[0].events.at(-1).type,'task_complete')
 }finally{clearTimeout(timer);if(child.exitCode===null&&!child.signalCode){const exit=once(child,'exit');child.kill();await exit}}
 const local=join(home,'local')
 mkdirSync(local)
 const localFile=join(local,'rollout-test.jsonl')
 writeFileSync(localFile,life('task_started'))
 const config={'remote-projects':[state['remote-projects'][0]]}
 const combined=spawn(bin,['observe',local,JSON.stringify(config)],{env,stdio:['ignore','pipe','inherit']})
 const deadline=setTimeout(()=>combined.kill(),10000)
 try{
   const input=createInterface({input:combined.stdout})[Symbol.asyncIterator]()
   async function until(predicate){
     for(;;){
       const {done,value}=await input.next()
       assert(!done,'timed out waiting for combined monitor')
       const item=JSON.parse(value)
       if(predicate(item))return item
     }
   }
   const online=v=>v.remote?.sources[0].ok
   assert.equal((await until(online)).remote.threads[0].id,'A')
   writeFileSync(join(home,'offline'),'')
   process.kill(Number(readFileSync(join(home,'pid--e'),'utf8')))
   const offline=await until(v=>v.remote?.sources[0].ok===false)
   assert.equal(offline.remote.threads[0].state,'stale')
   appendFileSync(localFile,life('task_complete'))
   await until(v=>v.state==='completed')
   appendFileSync(path,life('task_started'))
   rmSync(join(home,'offline'))
   assert.equal((await until(online)).remote.threads[0].state,'running')
   console.log('PASS combined monitor, active SSH loss, stale cache, local completion, automatic remote recovery')
 }finally{
   clearTimeout(deadline)
   if(combined.exitCode===null&&!combined.signalCode){const exit=once(combined,'exit');combined.kill();await exit}
 }
 console.log('PASS remote rows, disconnect, stale, reconnect, read-only Rust SFTP via isolated mock SSH')
}finally{rmSync(home,{recursive:true,force:true})}
