import {appendFileSync,readFileSync,mkdtempSync,mkdirSync,writeFileSync,symlinkSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {spawn,spawnSync} from 'node:child_process'
import {createInterface} from 'node:readline'
import {once} from 'node:events'
import {randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'
import {createCoreState} from '../../../scripts/agenttempo-core/schema.mjs'
const root=mkdtempSync(join(tmpdir(),'at-store-'))
const file=join(root,'core-v1.json')
const origin='http://127.0.0.1:4319'
const token=randomUUID()
const state=createCoreState()
const project=join(root,'workspace')
mkdirSync(project)
state.workstreams.items=[{id:'course',title:'Course',subtitle:project}]
state.workstreams.projectRoots.course=project
writeFileSync(file,JSON.stringify(state))
const media=join(root,'self-tools')
mkdirSync(media)
writeFileSync(join(media,'index.html'),'demo')
writeFileSync(join(media,'音频.mp3'),'abcdefghij')
symlinkSync(file,join(media,'outside'))
const archive=join(root,'.codex','sessions')
mkdirSync(archive,{recursive:true})
const id=randomUUID()
const event=payload=>JSON.stringify({type:'response_item',payload})+'\n'
writeFileSync(join(archive,'rollout-'+id+'.jsonl'),event({type:'message',role:'user',content:[{text:'科研测试 example'}]}))
const child=spawn(join(process.env.CARGO_TARGET_DIR,'release/at-core'),['serve-fixture',root],{env:{...process.env,AT_TEST_TOKEN:token},stdio:['ignore','pipe','inherit']})
const deadline=setTimeout(()=>child.kill(),30000)
try{
 const addr=(await createInterface({input:child.stdout})[Symbol.asyncIterator]().next()).value
 assert.match(addr,/^127\.0\.0\.1:\d+$/)
 const req=(path,init={})=>fetch('http://'+addr+path,{headers:{origin},signal:AbortSignal.timeout(8000),...init})
 assert.equal(await (await req('/self-tools/')).text(),'demo')
 const audio='/self-tools/音频.mp3'
 const head=await req(audio,{method:'HEAD'})
 assert.equal(head.headers.get('content-length'),'10')
 assert.equal(head.headers.get('content-type'),'audio/mpeg')
 assert.equal(await head.text(),'')
 for(const [range,text] of [['bytes=2-5','cdef'],['bytes=-2','ij'],['bytes=8-','ij']]){
 const part=await req(audio,{headers:{range}})
 assert.equal(part.status,206);assert.equal(await part.text(),text)
 }
 assert.equal((await req(audio,{headers:{range:'bytes=23-'} })).status,416)
 assert.equal((await req('/self-tools/outside')).status,403)
 assert.equal((await req('/self-tools/..%2Fcore-v1.json')).status,403)
 const search=await (await req('/api/session-content-search?q=科研测试')).json()
 assert.equal(search.results[0].id,id)
 assert(!Object.hasOwn(search.results[0],'path'))
 const preview='/api/session-preview?id='+id+'&q=example'
 assert.equal((await req(preview,{headers:{}})).status,403)
 assert.equal((await req(preview,{headers:{origin:'https://example.invalid'}})).status,403)
 const body=await (await req(preview)).json()
 assert.equal(body.messages[0].text,'科研测试 example')
 console.log('PASS static files, HEAD, media ranges, path boundaries, Unicode search and authorized preview')
 const post=(path,body={},extra={})=>req('/api/'+path,{method:'POST',headers:{origin,'x-agenttempo-core-token':token,...extra},body:JSON.stringify(body)})
 const success=async pending=>{const r=await pending;const body=await r.json();assert.equal(r.status,200,JSON.stringify(body).slice(0,160));return body}
 for(const name of ['jujian','replyloop']){
   const status=await success(req('/api/'+name+'/status'))
   assert.equal(status.writeToken,token)
   assert.equal((await post(name+'/start',{}, {'x-agenttempo-core-token':'wrong'})).status,403)
   assert.equal((await success(post(name+'/start'))).running,true)
 }
 assert.equal((await success(post('replyloop/stop'))).running,false)
 const speech=await success(req('/api/still-reader/speech-token'))
 assert.notEqual(speech.token,token)
 assert.equal((await post('still-reader/speech')).status,403)
 const voiceHeaders={'x-reader-speech-token':speech.token}
 assert.equal((await post('still-reader/speech',{text:'test',voice:'unknown'},voiceHeaders)).status,400)
 assert.equal((await success(post('still-reader/speech',{text:'test',voice:'zh-CN-YunyangNeural'},voiceHeaders))).simulated,true)
 assert.equal((await success(post('native-alert',{title:'Demo',body:'Test'}))).silent,true)
 assert.equal((await success(post('local-page',{page:'self-tools'}))).result,'simulated')
 assert.equal((await post('ai-session-search',{query:'?'})).status,400)
 assert.deepEqual((await success(post('ai-session-search',{query:'example'}))).results,[])
 assert.equal((await success(req('/api/v1/core/project-availability'))).projects.course.available,true)
 const create={workstreamId:'course',requestId:randomUUID()}
 assert.equal((await post('v1/core/sessions',create,{'x-agenttempo-core-token':'wrong'})).status,403)
 const one=await success(post('v1/core/sessions',create))
 const two=await success(post('v1/core/sessions',create))
 assert.equal(one.threadId,two.threadId)
 assert.equal(two.state.revision,1)
 assert.equal(two.opened,false)
 assert.deepEqual(readFileSync(join(root,'actions.log'),'utf8').trim().split('\n'),['silent-test','create'])
 const after=await success(req('/api/v1/core/state'))
 assert.equal(after.state.memberships.primaryAssignments[one.threadId],'course')
 const stream=await req('/api/page-presence?tabId=board')
 const reader=stream.body.getReader()
 const read=async()=>new TextDecoder().decode((await reader.read()).value)
 assert.match(await read(),/event: ready/)
 const links=[{workstreamId:'course',threadId:id}]
 const write=async payload=>{
   appendFileSync(join(archive,'rollout-'+id+'.jsonl'),JSON.stringify({type:'response_item',timestamp:new Date().toISOString(),payload})+'\n')
   assert.match(await read(),/event: sessions-changed/)
 }
 for(const [n,mode,currentWorkstreamId] of [[0,'quiet',null],[1,'balanced','course'],[2,'immediate',null]]){
   const config=await success(post('alert-config',{mode,links,currentWorkstreamId}))
   assert.equal(config.tracked,1)
   assert.equal((await success(req('/health'))).alerts.mode,mode)
   await write({type:'function_call',name:'request_permissions',call_id:'q'+n})
   await write({type:'function_call_output',call_id:'q'+n})
 }
 await reader.cancel()
 const actions=()=>readFileSync(join(root,'actions.log'),'utf8').trim().split('\n')
 for(let i=0;i<60&&(actions().length<3||spawnSync('pgrep',['-P',String(child.pid)]).status===0);i++)await new Promise(r=>setTimeout(r,50))
 assert.deepEqual(actions(),['silent-test','create','silent-test'])
 console.log('PASS waiting transitions, quiet mode, foreground suppression, one simulated silent alert')
 assert.equal(spawnSync('pgrep',['-P',String(child.pid)]).status,1)
 console.log('PASS isolated on-demand services, authorization, idempotent session creation and no remaining children')
}finally{
 clearTimeout(deadline)
 if(child.exitCode===null&&!child.signalCode){const done=once(child,'exit');child.kill();await done}
 rmSync(root,{recursive:true,force:true})
}
