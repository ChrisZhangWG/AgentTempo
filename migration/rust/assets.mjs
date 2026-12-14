// Serve the original shared directory over a private Unix socket only while in use.
import net from 'node:net'
import {open,realpath,unlink} from 'node:fs/promises'
import {homedir} from 'node:os'
import {join,sep} from 'node:path'
import {pipeline} from 'node:stream/promises'
process.umask(0o077)
const socket=join(homedir(),'Library/Application Support/AgentTempo/assets.sock')
const root=await realpath(join(homedir(),'Library/CloudStorage/OneDrive-Personal/self tools'))
let idle
let count=0
const server=net.createServer(async client=>{
 clearTimeout(idle)
 count++
 client.on('error',()=>{})
 client.setTimeout(30000,()=>client.destroy())
 let handle
 try{
   const lines=async function*(){
     let input=''
     client.setEncoding('utf8')
     for await(const chunk of client.iterator({destroyOnReturn:false})){
       input+=chunk
       if(input.length>16384)throw Error('Oversized request')
       while(input.includes('\n')){
         const i=input.indexOf('\n')
         yield JSON.parse(input.slice(0,i))
         input=input.slice(i+1)
       }
     }
   }()
   const name=(await lines.next()).value
   if(typeof name!=='string'||name.split('/').some(x=>x==='..'||!x))throw Error()
   const file=await realpath(join(root,name))
   if(!file.startsWith(root+sep))throw Error()
   handle=await open(file,'r')
   const info=await handle.stat()
   if(!info.isFile())throw Error()
   client.write(info.size+'\n')
   const [start,len]=(await lines.next()).value
   if(!Number.isSafeInteger(start)||!Number.isSafeInteger(len)||start<0||len<1||start+len>info.size)throw Error()
   await pipeline(handle.createReadStream({start,end:start+len-1}),client)
 }catch{client.destroy()}
 finally{
   await handle?.close().catch(()=>{})
   if(!--count)schedule()
 }
})
function schedule(){idle=setTimeout(()=>server.close(),15000)}
await unlink(socket).catch(e=>{if(e.code!=='ENOENT')throw e})
server.listen(socket,schedule)
