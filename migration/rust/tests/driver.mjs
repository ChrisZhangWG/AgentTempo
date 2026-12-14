// No native or network operations. Use the actual service modules with test
// transports. This is the sole worker entry point in the fixture build.
import {dispatch} from '../optional.mjs'
import {tmpdir} from 'node:os'
import {dirname,basename,join} from 'node:path'
import {realpathSync,readFileSync,appendFileSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
const root=realpathSync(process.env.HOME)
if(dirname(root)!==realpathSync(tmpdir())||!basename(root).startsWith('at-store-'))throw Error('Expected isolated home')
const {path,body}=JSON.parse(readFileSync(0,'utf8'))
const id='11111111-1111-4111-8111-111111111111'
const thread={id,projectId:'native-course',cwd:join(root,'workspace')}
const record=action=>appendFileSync(join(root,'actions.log'),action+'\n')
const host={
 sessions:{
   create:async(_,remember)=>{record('create');await remember({threadId:id,projectId:thread.projectId,phase:'created'});return thread},
   connect:async run=>run(async()=>({thread}))
 },
 openSession:async()=>false,openPage:async()=> 'simulated',
 notify:async()=>record('silent-test'),
 speech:async()=>({simulated:true}),
 ai:{config:async()=>({}),search:async()=>({results:[],scanned:0}),run:async()=>({payload:{queries:[],results:[]}})},
 jujian:{probe:async()=>({status:200,data:{app:'jujian'}}),launch:()=>{throw Error('Unexpected launch')}},
 replyLoop:{status:async()=>({running:false}),change:async action=>({running:action==='start'})}
}
try{
 const result=await dispatch(root,path,body,host)
 process.stdout.write(JSON.stringify({status:200,result}))
}catch(error){
 process.stdout.write(JSON.stringify({status:error.status??503,result:{error:error.message}}))
}
