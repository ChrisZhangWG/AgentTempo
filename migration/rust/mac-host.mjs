// No work on import. Keep OS effects behind injected functions so the
// isolated server cannot accidentally post a banner or open a real session.
import {execFile} from 'node:child_process'
import {join} from 'node:path'
import {promisify} from 'node:util'

const execute=promisify(execFile)
function runSpeech(python,script,payload){
 return new Promise((resolve,reject)=>{
   const child=execFile(python,[script],{timeout:30000,maxBuffer:8000000},(error,out)=>{
     if(error)return reject(Error('Voice synthesis failed'))
     try{resolve(JSON.parse(out))}catch{reject(Error('Invalid voice response'))}
   })
   child.stdin.on('error',()=>{})
   child.stdin.end(JSON.stringify(payload))
 })
}
export function macHost({home,toolsRoot,run=execute,speech=runSpeech}){
 return {
   async notify(title,body){
     const code='on run argv\nset t to item 1 of argv\nset b to item 2 of argv\ndisplay notification b with title t\nend run'
     await run('/usr/bin/osascript',['-e',code,'--',title,body],{timeout:5000})
   },
   async openPage(page){
     if(page==='agenttempo')await run('/usr/bin/open',[join(home,'Applications/AgentTempo.app')],{timeout:5000})
     else if(page==='self-tools')await run('/usr/bin/open',['http://127.0.0.1:4319/self-tools/'],{timeout:5000})
     else throw Error('Unknown page')
     return 'opened'
   },
   async openSession(url){
     if(!/^codex:\/\/threads\/[a-f0-9-]{36}$/i.test(url))return false
     try{await run('/usr/bin/open',[url],{timeout:5000});return true}catch{return false}
   },
   speech(payload){
     return speech(join(home,'Library/Application Support/Still Reader/speech-runtime/bin/python'),
       join(toolsRoot,'tools/still-reader/scripts/edge-speech.py'),payload)
   }
 }
}
