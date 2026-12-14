import {spawn} from 'node:child_process'
import {writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
export function referenceServer(temp){
writeFileSync(join(temp,'mock'),`#!/usr/bin/env node
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
 const {id}=JSON.parse(line)
 if(id!=null)console.log(JSON.stringify({id,result:{data:[]}}))
})`,{mode:0o700})
const server=resolve('../../scripts/codex-session-server.mjs')
return spawn(process.execPath,['--input-type=module','-e',`
import {Server} from "node:net"
const listen=Server.prototype.listen
Server.prototype.listen=function(...args){
 this.once('listening',()=>console.log(this.address().port))
 return listen.apply(this,args)
}
await import(${JSON.stringify(server)})`],{env:{PATH:process.env.PATH,HOME:temp,CODEX_HOME:join(temp,'.codex'),CODEX_EXECUTABLE:join(temp,'mock'),AGENTTEMPO_DATA_DIR:temp,HWM_ADAPTER_PORT:'0'},stdio:['ignore','pipe','inherit']})
}
