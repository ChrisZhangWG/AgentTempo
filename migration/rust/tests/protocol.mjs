import {createInterface} from 'node:readline'
import {readFileSync} from 'node:fs'
const input=JSON.parse(readFileSync('.codex/runtime.json'))
const send=(id,result)=>console.log(JSON.stringify({id,result}))
const pending=[]
for await(const line of createInterface({input:process.stdin})){
 const {method,id,params}=JSON.parse(line)
 if(method==='initialize')send(id,{})
 else if(method==='initialized')continue
 else if(method==='thread/list'&&params.archived===false&&params.limit===100){
   if(input.offline)process.exit(1)
   send(id,{data:input.listed})
 }else if(method==='thread/read'&&params.includeTurns===false){
   pending.push([id,{thread:input.retained.find(t=>t.id===params.threadId)}])
   if(pending.length===input.retained.length)for(const args of pending.reverse())send(...args)
 }else process.exit(2)
}
