import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {mkdtempSync,rmSync,statSync,appendFileSync,writeFileSync,utimesSync,renameSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import assert from 'node:assert/strict'
import {inspectRolloutCached} from '../../../scripts/codex-session-adapter.mjs'
const root=mkdtempSync(join(tmpdir(),'at-compare-'))
const path=join(root,'rollout-aaaa1111-2222-3333-4444-555555555555.jsonl')
const child=spawn(join(process.env.CARGO_TARGET_DIR,'release/at-core'),['follow',path],{stdio:['pipe','pipe','inherit']})
const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]()
let seq=0,checks=0
function line(type,payload){
 return JSON.stringify({timestamp:new Date(1750000000000+seq++).toISOString(),type,payload})+'\n'
}
async function check(state){
 child.stdin.write('\n')
 const got=JSON.parse((await lines.next()).value)
 const expected=await inspectRolloutCached({path,...statSync(path)})
 for(const k of new Set([...Object.keys(got),...Object.keys(expected)])){
   assert.deepEqual(got[k],expected[k],'event '+checks+' '+k)
 }
 if(state)assert.equal(got.state,state)
 checks++
}
async function add(type,payload,state){
 appendFileSync(path,line(type,payload))
 await check(state)
}
async function msg(text,extra={}){
 await add('response_item',{type:'message',role:'user',content:[{text}],...extra})
}
try{
 writeFileSync(path,'')
 await check('stale')
 await add('session_meta',{id:'example',cwd:'/fake',source:'cli'})
 await msg('<recommended_plugins>skip</environment_context>')
 await msg('skip',{internal_chat_message_metadata_passthrough:{content_item_kinds:['other']}})
 await msg('## My request for Codex: 你好 ![img](x) World')
 await add('event_msg',{type:'task_started'},'running')
 await add('response_item',{type:'function_call',name:'request_permissions',call_id:'a'},'waiting')
 await add('response_item',{type:'custom_tool_call',name:'request_user_input',call_id:'b'},'waiting')
 await add('response_item',{type:'custom_tool_call_output',call_id:'b'},'waiting')
 await add('response_item',{type:'function_call_output',call_id:'a'},'running')
 await add('event_msg',{type:'task_complete'},'completed')
 await add('event_msg',{type:'task_started'},'completed')
 await add('response_item',{type:'message',role:'assistant'},'running')
 for (const text of ['<heartbeat><instructions>  sync  </instructions></heartbeat>','<send_user_message_question_reply>[{"answer":["A","B"]}]</send_user_message_question_reply>','<response-annotations>[{"annotation":"note"}]</response-annotations>## My request: <image>foo</image>','测试'.repeat(100),'## My request: <image name="x">foo</image> hi','🚀'.repeat(50)])await msg(text)
 await add('response_item',{type:'function_call_output',output:'x'.repeat(2097152)})
 const part=line('event_msg',{type:'task_complete'})
 appendFileSync(path,part.slice(0,23));await check('running')
 appendFileSync(path,part.slice(23));await check('completed')
 await add('response_item',{type:'function_call',name:'request_user_input',call_id:'c'},'waiting')
 await add('event_msg',{type:'task_complete'},'completed')
 writeFileSync(path,line('session_meta',{id:'fork',attached_thread:true,forked_from_id:'root',source:{subagent:{thread_spawn:{depth:1}}}}))
 await check('stale')
 await add('event_msg',{type:'task_started'},'running')
 utimesSync(path,new Date(0),new Date(Date.now()-800000));await check('stale')
 writeFileSync(path+'.new',line('session_meta',{id:'new'}));renameSync(path+'.new',path);await check('stale')
 for(let i=0;i<100;i++){
 await msg('task '+i)
 await add('event_msg',{type:'task_started'},'running')
 await add('event_msg',{type:'task_complete'},'completed')
 }
 console.log('PASS',checks,'full JSON snapshots compared to Node')
}finally{child.stdin.end();child.kill();rmSync(root,{recursive:true,force:true})}
