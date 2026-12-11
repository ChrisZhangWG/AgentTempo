import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';

// Exercise the actual HTTP adapter against disposable state, never the user's board.
test('Adapter isolates disposable state and rejects the retired Studio origin', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'at-adapter-boundary-'));
  const reservation = createServer();
  await new Promise(resolve => reservation.listen(0, '127.0.0.1', resolve));
  const port = reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));
  const child = spawn(process.execPath, ['scripts/codex-session-server.mjs'], {
    cwd: new URL('..', import.meta.url),
    env: { ...process.env, AGENTTEMPO_DATA_DIR: directory, HWM_ADAPTER_PORT: String(port) },
    stdio: 'ignore',
  });
  const base = `http://127.0.0.1:${port}`;
  try {
    let ready = false;
    for (let attempt = 0; attempt < 50; attempt++) {
      try { ready = (await fetch(`${base}/health`)).ok; } catch {}
      if (ready) break;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.ok(ready, 'Temporary adapter is reachable');
    assert.equal((await fetch(`${base}/api/session-preview?id=12345678-1234-1234-1234-123456789abc`)).status, 403, 'Message previews require an authorized local page');
    assert.equal((await fetch(`${base}/api/session-preview?id=../../outside`, {headers:{Origin:'http://127.0.0.1:3000'}})).status, 400, 'A preview accepts a session ID, never a filesystem path');
    const first = await fetch(`${base}/api/v1/core/state`, { headers: {Origin:'http://127.0.0.1:3000'} });
    assert.equal(first.headers.get('access-control-allow-origin'),'http://127.0.0.1:3000');
    const {state,writeToken} = await first.json();
    const replacement = structuredClone(state);
    replacement.overview.projectRailHidden = true;
    const request = origin => ({method:'PUT',headers:{Origin:origin,'Content-Type':'application/json','If-Match':`"core-${state.revision}"`,'X-AgentTempo-Core-Token':writeToken},body:JSON.stringify({state:replacement,mutationId:crypto.randomUUID()})});
    const rejected = await fetch(`${base}/api/v1/core/state`,request('http://localhost:3100'));
    assert.equal(rejected.status,403);
    assert.equal(rejected.headers.get('access-control-allow-origin'),null);
    const accepted = await fetch(`${base}/api/v1/core/state`,request('http://127.0.0.1:3000'));
    assert.equal(accepted.status,200);
    const saved = (await accepted.json()).state;
    assert.equal(saved.overview.projectRailHidden,true);
    assert.equal(JSON.parse(await readFile(join(directory,'core-v1.json'),'utf8')).overview.projectRailHidden,true);
    const stale = await fetch(`${base}/api/v1/core/state`,request('http://127.0.0.1:3000'));
    assert.equal(stale.status,409);
    const creation = { workstreamId: 'course', requestId: crypto.randomUUID() };
    assert.equal((await fetch(`${base}/api/v1/core/sessions`, {
      method: 'POST', headers: {Origin:'http://127.0.0.1:3000','Content-Type':'application/json'}, body: JSON.stringify(creation),
    })).status, 403);
    const offline = structuredClone(saved);
    const missing = join(directory, 'disconnected-course');
    offline.workstreams.items = [{id:'course',title:'Course',subtitle:missing}];
    offline.workstreams.projectRoots = {course:missing};
    const seeded = await fetch(`${base}/api/v1/core/state`, {
      method:'PUT', headers:{Origin:'http://127.0.0.1:3000','Content-Type':'application/json','If-Match':`"core-${saved.revision}"`,'X-AgentTempo-Core-Token':writeToken},
      body:JSON.stringify({state:offline,mutationId:crypto.randomUUID()}),
    });
    assert.equal(seeded.status,200);
    const beforeCreation = (await seeded.json()).state;
    const availability = await (await fetch(`${base}/api/v1/core/project-availability`)).json();
    assert.equal(availability.projects.course.available,false);
    const blocked = await fetch(`${base}/api/v1/core/sessions`, {
      method:'POST',headers:{Origin:'http://127.0.0.1:3000','Content-Type':'application/json','X-AgentTempo-Core-Token':writeToken},body:JSON.stringify(creation),
    });
    assert.equal(blocked.status,422);
    const afterCreation = (await (await fetch(`${base}/api/v1/core/state`)).json()).state;
    assert.deepEqual(afterCreation,beforeCreation);
  } finally {
    child.kill('SIGTERM');
    await new Promise(resolve => child.once('exit',resolve));
    await rm(directory,{recursive:true,force:true});
  }
});
