import {readFileSync,realpathSync,mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {spawn} from 'node:child_process'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'
import {createCoreState} from '../../../scripts/agenttempo-core/schema.mjs'
const home=realpathSync(mkdtempSync(join(tmpdir(),'at-native-')))
const root=join(home,'Library/Application Support/AgentTempo/state')
const sessions=join(home,'.codex/sessions')
const id=randomUUID()
const bin=join(process.env.CARGO_TARGET_DIR,'release/at-core')
const state=createCoreState()
state.workstreams.items=[{id:'course',title:'Course',subtitle:home}]
state.workstreams.projectRoots.course=home
mkdirSync(root,{recursive:true});mkdirSync(sessions,{recursive:true})
writeFileSync(join(root,'core-v1.json'),JSON.stringify(state))
const rollout=join(sessions,'rollout-'+id+'.jsonl')
writeFileSync(rollout,JSON.stringify({type:'response_item',payload:{type:'message',role:'user',content:[{text:'测试 AgentTempo Sample'}]}})+'\n')
let calls=0,failAt=null
const server=createServer(async(req,res)=>{
 assert.equal(req.url,'/v1/responses')
 assert.equal(req.headers.authorization,'Bearer test-only')
 let input='';for await(const part of req)input+=part
 const data=JSON.parse(input);assert.equal(data.store,false)
 const expanded=data.text.format.name==='session_search_terms'
 if(failAt===expanded){
  res.writeHead(429);res.end(JSON.stringify({error:{code:'credit_balance_exhausted',message:'private error'}}));return
 }
 const answer=expanded?{queries:['Sample']}:{results:[{id:randomUUID(),evidenceIndex:0},{id,evidenceIndex:99},{id,evidenceIndex:0,summary:'good'}]}
 calls++;res.end(JSON.stringify({status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(answer)}]}]}))
})
server.listen(0,'127.0.0.1');await once(server,'listening')
const mock=join(home,'mock.mjs')
writeFileSync(mock,`#!${process.execPath}
import {createInterface} from 'node:readline'
import {appendFileSync} from 'node:fs'
const thread={historyMode:'paginated',id:'${id}',projectId:'p',cwd:process.env.HOME,path:'${rollout}'}
for await(const line of createInterface({input:process.stdin})){
 const {method,id,params}=JSON.parse(line)
 if(!id)continue
 appendFileSync('calls',method+'\\n')
 let result=method==='project/list'?{data:[{id:'p',name:'Course',roots:[{path:process.env.HOME}]}]}:{thread}
 if(method==='thread/start'&&(params.historyMode!=='paginated'||params.ephemeral!==false||params.projectId!=='p'))process.exit(1)
 console.log(JSON.stringify({id,result}))
}`,{mode:0o700})
async function run(path,body){
 const p=spawn(bin,['worker'],{cwd:home,env:{HOME:home,PATH:'/usr/bin:/bin',AT_NO_OPEN:'1',CODEX_EXECUTABLE:mock,OPENAI_API_KEY:'test-only',OPENAI_BASE_URL:'http://127.0.0.1:'+server.address().port+'/v1'}})
 let data='';p.stdout.on('data',s=>data+=s)
 p.stdin.end(JSON.stringify({path,body}))
 assert.equal((await once(p,'close'))[0],0)
 return JSON.parse(data)
}
try{
 assert.equal((await run('search',{q:'测试'})).result.results[0].id,id)
 assert.match(JSON.stringify((await run('preview',{id,q:'Sample'})).result),/AgentTempo/)
 const ai=await run('/api/ai-session-search',{mode:'deep',query:'测试'})
 assert.equal(ai.status,200);assert.equal(calls,2)
 assert.deepEqual(ai.result.results.map(x=>x.summary),['good'])
 console.log('PASS Rust search, preview, AI expansion, ranking and invalid evidence filtering')
 for(const phase of [true,false]){
  failAt=phase
  const r=await run('/api/ai-session-search',{mode:phase?'fast':'deep',query:'测试'})
  assert.equal(r.status,200);assert.equal(r.result.searchedBy,'local');assert.equal(r.result.fallbackReason,'quota')
  assert.deepEqual(r.result.results.map(x=>x.id),[id])
  assert.deepEqual(Object.keys(r.result.results[0]).sort(),['id','snippet','title'])
  assert(!JSON.stringify(r).includes('private error'))
  const excluded=await run('/api/ai-session-search',{mode:'deep',query:'测试',excludedIds:[id]})
  assert.deepEqual(excluded.result.results,[])
 }
 failAt=null
 assert.equal((await run('/api/ai-session-search',{mode:'fast',query:'测试'})).result.searchedBy,'openai-api')
 console.log('PASS API quota fallback during expansion and ranking, exclusions and recovery')
 const body={requestId:randomUUID(),workstreamId:'course'}
 const path='/api/v1/core/sessions'
 const a=await run(path,body),b=await run(path,body)
 assert.equal(a.result.threadId,id);assert.equal(b.result.threadId,id)
 assert.equal(b.result.state.revision,1)
 assert.equal((await run(path,{...body,taskId:'gone'})).status,409)
 assert.equal(readFileSync(join(home,'calls'),'utf8').split('thread/start').length,2)
 console.log('PASS Rust creation against mock RPC, persisted history check, idempotency, rejected changed request')
}finally{server.close();rmSync(home,{recursive:true,force:true})}
