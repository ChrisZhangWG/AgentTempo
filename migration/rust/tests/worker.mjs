import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
const home=mkdtempSync(join(tmpdir(),'at-worker-'))
const sessions=join(home,'.codex/sessions')
const id='11111111-aaaa-bbbb-cccc-111111111111'
function run(path,body){
 const env={HOME:home,PATH:process.env.PATH,AGENTTEMPO_DATA_DIR:join(home,'Library/Application Support/AgentTempo/state')}
 const {status,result}=JSON.parse(execFileSync(process.execPath,['--optimize-for-size','--memory-saver-mode','worker.mjs'],{env,input:JSON.stringify({path,body})}))
 assert.equal(status,200)
 return result
}
try{
 mkdirSync(sessions,{recursive:true})
 writeFileSync(join(sessions,'rollout-'+id+'.jsonl'),JSON.stringify({type:'response_item',payload:{type:'message',role:'user',content:[{text:'测试 AgentTempo 查询'}]}})+'\n')
 assert.equal(run('search',{q:'测试'}).results[0].id,id)
 assert.match(JSON.stringify(run('preview',{id,q:'测试',anchor:''})),/AgentTempo/)
 console.log('PASS one-shot production worker, isolated Chinese search and preview')
}finally{rmSync(home,{recursive:true,force:true})}
