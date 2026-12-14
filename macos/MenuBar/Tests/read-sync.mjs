import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { Readable } from 'node:stream'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { AgentTempoCoreClient } from '../../../app/lib/agenttempo-core-client.ts'
import { createCoreState } from '../../../scripts/agenttempo-core/schema.mjs'
const root = mkdtempSync(join(tmpdir(),'at-store-'))
const id = randomUUID()
const board = createCoreState()
board.workstreams.items = [{id:'p', title:'Sync', subtitle:''}]
board.workstreams.projectRoots = {p:root}
board.overview.projectOrderIds = ['p']
board.overview.pinnedWorkstreamIds = ['p']
board.overview.projectLanes = {p:'focus'}
board.overview.selectedThreads = {p:[id]}
board.memberships.primaryAssignments[id] = 'p'
const file = join(root,'core-v1.json')
writeFileSync(file,JSON.stringify(board))
const dir = join(root,'.codex','sessions')
mkdirSync(dir,{recursive:true})
writeFileSync(join(dir,'rollout-'+id+'.jsonl'), JSON.stringify({type:'session_meta',payload:{id}})+'\n')
const swift = join(root,'sync')
let server, menu
try {
  execFileSync('swiftc',['Board.swift','Tests/ReadSync.swift','-o',swift])
  server=spawn(process.argv[2] || join(process.env.CARGO_TARGET_DIR,'release/at-core'),['serve-fixture',root],{
    env:{...process.env,AT_TEST_TOKEN:randomUUID()},stdio:['ignore','pipe','inherit']})
  const addr=(await createInterface({input:server.stdout})[Symbol.asyncIterator]().next()).value
  assert.match(addr,/^127\.0\.0\.1:\d+$/)
  const port = addr.split(':')[1]
  assert.notEqual(port,'4319')
  const url='http://'+addr+'/api/'
  const client=new AgentTempoCoreClient(url+'v1/core')
  const nativeFetch=globalThis.fetch
  globalThis.fetch=(path,options)=>nativeFetch(path,{...options,headers:{...options?.headers,Origin:'http://127.0.0.1:4319'}})
  await client.getState()
  const stream=await fetch(url+'page-presence?tabId=test-board',{signal:AbortSignal.timeout(10000)})
  const lines=createInterface({input:Readable.fromWeb(stream.body)})[Symbol.asyncIterator]()
  assert.equal((await lines.next()).value,'event: ready')
  async function revision(n,unread) {
    while (true) {
      const line=await lines.next()
      assert.ok(!line.done)
      if (line.value==='event: board-revision' && (await lines.next()).value==='data: '+n) break
    }
    const current=await client.getState()
    assert.equal(Boolean(current.attention.unreadSince[id]),unread)
    assert.deepEqual(current.overview,board.overview)
    assert.deepEqual(current.attention,JSON.parse(readFileSync(file)).attention)
    console.log('PASS board event and disk revision', n,unread)
  }
  menu=spawn(swift,[port],{stdio:'inherit'})
  const exit=once(menu,'exit')
  await revision(1,true)
  await new Promise(r=>setTimeout(r,250))
  await client.setThreadUnread(id,false,undefined,123)
  await revision(2,false)
  await new Promise(r=>setTimeout(r,250))
  await client.setThreadUnread(id,true,Date.now())
  await revision(3,true)
  await revision(4,false)
  assert.equal((await exit)[0],0)
  execFileSync(swift,[port,'--chat'],{timeout:15000})
  const saved = await client.getState()
  const draft = '11111111-1111-4111-8111-111111111111'
  assert.equal(saved.memberships.primaryAssignments[draft],'p')
  assert.deepEqual(saved.overview.selectedThreads.p.slice().sort(),[id,draft].sort())
  assert.equal(readFileSync(join(root,'actions.log'),'utf8').trim(),'create')
  console.log('PASS new chat, duplicate click guard, retry and desktop sync')
} finally {
  if (menu?.exitCode===null) menu.kill()
  if (server?.exitCode===null) {server.kill(); await once(server,'exit')}
  rmSync(root,{recursive:true,force:true})
}
