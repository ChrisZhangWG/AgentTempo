import {macHost} from '../mac-host.mjs'
import {dispatch} from '../optional.mjs'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
const calls=[]
const host=macHost({home:'/fixture',toolsRoot:'/tools',run:async(...args)=>calls.push(args),speech:async(...args)=>calls.push(args)})
const title='Demo 含中文 "quotes"'
await dispatch('/fixture','/api/native-alert',{title,body:'Test'},host)
assert.equal(calls[0][0],'/usr/bin/osascript')
assert(!calls[0][1][1].includes(title))
assert.deepEqual(calls[0][1].slice(-2),[title,'Test'])
for(const page of ['agenttempo','self-tools'])await dispatch('/fixture','/api/local-page',{page},host)
assert.deepEqual(calls[1][1],['/fixture/Applications/AgentTempo.app'])
assert.deepEqual(calls[2][1],['http://127.0.0.1:4319/self-tools/'])
assert.equal(await host.openSession('https://example.invalid'),false)
const url='codex://threads/'+randomUUID()
assert.equal(await host.openSession(url),true)
assert.deepEqual(calls[3][1],[url])
const voice={text:'本地测试',voice:'zh-CN-YunyangNeural'}
await dispatch('/fixture','/api/still-reader/speech',voice,host)
assert.deepEqual(calls[4],['/fixture/Library/Application Support/Still Reader/speech-runtime/bin/python','/tools/tools/still-reader/scripts/edge-speech.py',voice])
console.log('PASS macOS action arguments via injected executor, no OS action performed')
