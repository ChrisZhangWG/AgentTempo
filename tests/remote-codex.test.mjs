import test from 'node:test';
import assert from 'node:assert/strict';
import { remoteCodexSnapshot, remoteProjectsFromState, remoteThreadsForProjects, readSSHMetadata, normalizeRemotePath } from '../scripts/agenttempo-core/remote-codex.mjs';
import { codexProjectsFromState } from '../scripts/codex-session-adapter.mjs';
const state = { 'local-projects': { local: {id:'local',name:'Local',rootPaths:['/local']} }, 'remote-projects': [{id:'remote',label:'Windows Codex',hostId:'remote-ssh-discovered:windows',remotePath:'D:/example/codex'}] };
const row = {id:'session',name:'Remote work',cwd:'\\\\?\\D:\\example\\codex\\child',recency_at:42};
test('includes SSH projects alongside local registry with host-scoped roots', () => {
  const projects = codexProjectsFromState(state);
  assert.equal(projects.length,2); assert.equal(projects[1].name,'Windows Codex');
  assert.match(projects[1].root,/^ssh:\/\//); assert.equal(normalizeRemotePath(row.cwd),'D:/example/codex/child');
  assert.equal(codexProjectsFromState({'remote-projects':state['remote-projects']}).length,1);
});
test('catalogue respects assignments, excludes archived branch/internal records and path siblings', () => {
  const projects=remoteProjectsFromState(state);
  const s={...state,'thread-project-assignments':{moved:{projectKind:'local',projectId:'local'},assigned:{projectKind:'remote',projectId:'remote',hostId:projects[0].hostId}}};
  const rows=[row,{...row,id:'moved'},{...row,id:'assigned',cwd:'C:/elsewhere'},{...row,id:'sibling',cwd:'D:/example/codex-other'},{...row,id:'branch',attached_thread_parent_id:'session'},{...row,id:'guardian',source:JSON.stringify({subagent:{other:'guardian'}})}];
  assert.deepEqual(remoteThreadsForProjects(rows,projects,s).map(t=>t.id),['session','assigned']);
});
test('offline refresh retains catalogue but clears live claims; reconnect recovers',async()=>{
  const cache=new Map();let calls=0;let offline=false;
  const readHost=async()=>{calls++;if(offline)throw new Error('offline');return [{...row,events:[{type:'task_complete',at:100}]}]};
  const a=await remoteCodexSnapshot({state,cache,readHost,now:0});assert.equal(a.threads[0].state,'completed');
  await remoteCodexSnapshot({state,cache,readHost,now:100});assert.equal(calls,1);
  offline=true;const b=await remoteCodexSnapshot({state,cache,readHost,now:16000});assert.equal(b.sources[0].ok,false);assert.equal(b.threads[0].state,'stale');assert.equal(b.threads[0].id,'session');
  offline=false;const c=await remoteCodexSnapshot({state,cache,readHost,now:32000});assert.equal(c.sources[0].ok,true);assert.equal(c.threads.length,1);
});
test('rejects shell syntax in host aliases without launching SSH',async()=>{await assert.rejects(readSSHMetadata('remote-ssh-discovered:host;echo bad'),/Unsupported/)});
