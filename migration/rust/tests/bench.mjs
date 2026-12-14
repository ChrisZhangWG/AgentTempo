import {mkdtempSync,rmSync,writeFileSync,statSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {spawnSync} from 'node:child_process'
import {inspectRolloutCached} from '../../../scripts/codex-session-adapter.mjs'
if(process.argv[2]==='node'){
 for(const path of process.argv.slice(3))console.log(JSON.stringify(await inspectRolloutCached({path,...statSync(path)})))
}else{
 const root=mkdtempSync(join(tmpdir(),'at-replay-'))
 try{
 const text=Array.from({length:250},(_,i)=>JSON.stringify({timestamp:'2026-01-01T00:00:00Z',type:'response_item',payload:i%10?{type:'function_call_output',output:'x'.repeat(900)}:{type:'message',role:'user',content:[{text:'中文 demo '+i}]}})).join('\n')+'\n'
 const paths=Array.from({length:120},(_,i)=>{const path=join(root,'rollout-'+i+'.jsonl');writeFileSync(path,text);return path})
 for(let i=0;i<3;i++){
 for(const mode of (i%2?['rust','node']:['node','rust'])){
 const args=mode==='rust'?[join(process.env.CARGO_TARGET_DIR,'release/at-core'),'parse']:[process.execPath,'--optimize-for-size','--memory-saver-mode','--max-semi-space-size=2',process.argv[1],'node']
 const r=spawnSync('/usr/bin/time',['-l',...args,...paths],{stdio:['ignore','ignore','pipe'],encoding:'utf8',timeout:60000})
 if(r.status!==0)throw Error(r.stderr)
 console.log(mode,r.stderr.split('\n').filter(l=>/real |peak memory footprint|maximum resident/.test(l)).map(l=>l.trim()).join(' | '))
 }}
 }finally{rmSync(root,{recursive:true,force:true})}
}
