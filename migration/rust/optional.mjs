// One request per process. External actions are supplied by the host adapter.
// No daemon, listener or access to the production state directory by default.
import {join} from 'node:path'

function requireInput(valid){
 if(!valid)throw Object.assign(Error('Invalid request'),{status:400})
}

export async function dispatch(rootDir,path,body,host){
 const action=path.split('/').at(-1)
 if(path.startsWith('/api/replyloop/')){
   const {replyLoopStatus,changeReplyLoop}=await import('../../scripts/replyloop-service.mjs')
   const service=host.replyLoop??{status:replyLoopStatus,change:changeReplyLoop}
   return action==='status'?service.status():service.change(action)
 }
 if(path.startsWith('/api/jujian/')){
   const {createJujianService}=await import('../../scripts/jujian-service.mjs')
   const service=createJujianService(host.jujian)
   return action==='status'?service.status():service.start()
 }
 if(path==='/api/ai-session-search'){
   const {query,mode='fast',excludedIds=[]}=body
   requireInput(typeof query==='string'&&query.trim().length>=2&&query.trim().length<=300
     &&['fast','deep','luna'].includes(mode)&&Array.isArray(excludedIds)&&excludedIds.length<=1000
     &&excludedIds.every(x=>typeof x==='string'&&/^[0-9a-f-]{36}$/i.test(x)))
   const {createAISessionSearch}=await import('../../scripts/agenttempo-core/openai-session-search.mjs')
   return createAISessionSearch(host.ai)(join(host.home??rootDir,'.codex/sessions'),query.trim(),{
     mode,excludedIds,additionalRoots:[join(host.home??rootDir,'.codex/archived_sessions')]
   })
 }
 if(path==='/api/still-reader/speech'){
   requireInput(typeof body.text==='string'&&body.text.trim()&&body.text.length<=1000
     &&['zh-CN-YunyangNeural','zh-CN-XiaoxiaoNeural'].includes(body.voice))
   return host.speech({text:body.text,voice:body.voice})
 }
 if(path==='/api/native-alert'){
   requireInput(typeof body.title==='string'&&body.title.trim()&&typeof body.body==='string'&&body.body.trim())
   await host.notify(body.title.trim().slice(0,120),body.body.trim().slice(0,280))
   return {ok:true,delivery:'macOS',silent:true}
 }
 if(path==='/api/local-page'){
   requireInput(body.page==='self-tools'||body.page==='agenttempo')
   return {ok:true,page:body.page,result:await host.openPage(body.page)}
 }
 if(path==='/api/v1/core/migrations/local-storage'){
   requireInput(body.legacy&&typeof body.legacy==='object'&&!Array.isArray(body.legacy))
   const {CoreStore}=await import('../../scripts/agenttempo-core/store.mjs')
   const {migrateLegacyLocalStorage,legacyPayloadHash}=await import('../../scripts/agenttempo-core/migrate-local-storage.mjs')
   const store=new CoreStore({rootDir})
   const sourceHash=legacyPayloadHash(body.legacy)
   await store.archiveMigrationSource(sourceHash,JSON.stringify(body.legacy))
   return store.migrate(migrateLegacyLocalStorage(body.legacy),{sourceHash})
 }
 if(path==='/api/v1/core/project-availability'||path==='/api/v1/core/sessions'){
   const {CoreStore}=await import('../../scripts/agenttempo-core/store.mjs')
   const store=new CoreStore({rootDir})
   const {SessionCreationService}=await import('../../scripts/agenttempo-core/session-creation.mjs')
   const service=new SessionCreationService({...host.sessions,store})
   if(action==='project-availability')return {projects:await service.availability()}
   const saved=await service.launch(body)
   return {...saved,opened:await host.openSession(saved.url)}
 }
 throw Object.assign(Error('Unknown route'),{status:404})
}
