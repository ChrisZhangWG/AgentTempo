// Only started on demand by the loopback service. No listener or long-lived cache.
import {homedir} from 'node:os'
import {join} from 'node:path'
import {dispatch} from './optional.mjs'
import {macHost} from './mac-host.mjs'

const home=homedir()
const rootDir=join(home,'Library/Application Support/AgentTempo/state')
const host={home,...macHost({home,toolsRoot:join(home,'Library/CloudStorage/OneDrive-Personal/self tools')})}
async function execute(path,body){
 if(path==='titles'){
   const {CoreStore}=await import('../../scripts/agenttempo-core/store.mjs')
   const {SessionCreationService}=await import('../../scripts/agenttempo-core/session-creation.mjs')
   await new SessionCreationService({store:new CoreStore({rootDir})}).refreshTitles(body.threads)
   return {ok:true}
 }
 if(path==='preview'||path==='search'){
   const {searchSessionArchive,previewSessionArchive}=await import('../../scripts/agenttempo-core/session-search-service.mjs')
   const dir=join(home,'.codex/sessions')
   const opts={additionalRoots:[join(home,'.codex/archived_sessions')]}
   if(path==='preview'){
     const found=await previewSessionArchive(dir,body.id,{...opts,query:body.q,anchor:body.anchor})
     if(!found)throw Object.assign(Error('This conversation is no longer in the local archive.'),{status:404})
     return found
   }
   const found=await searchSessionArchive(dir,body.q,opts)
   return {...found,results:found.results.map(({id,title,snippet,passages,matched,updatedAt})=>({id,title,snippet,passages,matched,updatedAt}))}
 }
 return dispatch(rootDir,path,body,host)
}
try{
 let input=''
 for await(const chunk of process.stdin)input+=chunk.toString('latin1')
 const {path,body}=JSON.parse(Buffer.from(input,'latin1').toString())
 const result=await execute(path,body)
 process.stdout.write(JSON.stringify({status:200,result}))
}catch(e){
 process.stdout.write(JSON.stringify({status:e.status??503,result:{error:e.status?e.message:'Local service unavailable',...(e.code==='session_creation_needs_new_request'?{code:e.code}:{})}}))
}
