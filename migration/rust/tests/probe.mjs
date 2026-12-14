import {spawnSync} from 'node:child_process'
import {mkdtempSync,rmSync,realpathSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import assert from 'node:assert/strict'
const make=()=>realpathSync(mkdtempSync(join(tmpdir(),'at-store-')))
const empty=make()
try{
 const native=spawnSync(join(process.env.CARGO_TARGET_DIR,'release/at-core'),['empty-probe',empty],{encoding:'utf8',timeout:30000})
 assert.equal(native.status,0,native.stderr.slice(-300))
 console.log(native.stdout.trim())
}finally{rmSync(empty,{recursive:true,force:true})}
for(let i=0;i<3;i++){
 const home=make()
 try{
 const res=spawnSync('/usr/bin/time',['-l',join(process.env.CARGO_TARGET_DIR,'release/at-core'),'fixture-worker'],{input:JSON.stringify({path:'/api/jujian/status',body:{}}),encoding:'utf8',timeout:6000,env:{HOME:home,PATH:process.env.PATH,TMPDIR:tmpdir()}})
 assert.equal(res.status,0)
 assert.equal(JSON.parse(res.stdout).status,200)
 console.log('one-shot worker',res.stderr.split('\n').filter(x=>/peak memory footprint|real /.test(x)).map(x=>x.trim()).join(' | '))
 }finally{rmSync(home,{recursive:true,force:true})}
}
