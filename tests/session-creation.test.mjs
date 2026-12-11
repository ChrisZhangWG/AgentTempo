import test from 'node:test';
import assert from 'node:assert/strict';
import { access, chmod, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CoreStore } from '../scripts/agenttempo-core/store.mjs';
import { SessionCreationService, createNativeSession, waitForSessionFile } from '../scripts/agenttempo-core/session-creation.mjs';
import { withCodexAppServer } from '../scripts/codex-app-client.mjs';

const threadId = '11111111-1111-4111-8111-111111111111';
async function fixture(run) {
  const root = await mkdtemp(join(tmpdir(), 'at-session-creation-'));
  const project = join(root, 'course');
  await mkdir(project);
  const store = new CoreStore({ rootDir: join(root, 'state') });
  const state = await store.read();
  state.workstreams.items = [{ id: 'course', title: 'Course', subtitle: project }, { id: 'other', title: 'Other', subtitle: '' }];
  state.workstreams.projectRoots = { course: project };
  state.overview.projectOrderIds = ['other', 'course'];
  state.timeline.tasks = [{ id: 'task', workstreamId: 'course', title: 'Assignment', completed: false, sessionIds: [] }];
  await store.replace(state, { expectedRevision: 0, mutationId: crypto.randomUUID() });
  try { await run({ root, project, store }); } finally { await rm(root, { recursive: true, force: true }); }
}

test('an offline directory prevents creation before any native call or membership write', () => fixture(async ({ project, store }) => {
  await rm(project, { recursive: true });
  let calls = 0;
  const service = new SessionCreationService({ store, create: async () => { calls++; } });
  assert.equal((await service.availability()).course.available, false);
  const before = await store.read();
  await assert.rejects(service.launch({ workstreamId: 'course', requestId: crypto.randomUUID() }), /unavailable/);
  assert.equal(calls, 0);
  assert.deepEqual(await store.read(), before);
  await mkdir(project);
  assert.equal((await service.availability()).course.available, true);
}));

test('creation links the returned identity and task; duplicate clicks and a lost reply never create another chat', () => fixture(async ({ project, store }) => {
  let calls = 0;
  const create = async (target, remember) => {
    calls++;
    await remember({ threadId, projectId: 'native-course', phase: 'created' });
    return { id: threadId, projectId: 'native-course', cwd: project };
  };
  const connect = async (run) => run(async () => ({ thread: { id: threadId, projectId: 'native-course', cwd: project } }));
  const service = new SessionCreationService({ store, create, connect });
  const request = { workstreamId: 'course', taskId: 'task', requestId: crypto.randomUUID() };
  const [one, two] = await Promise.all([service.launch(request), service.launch(request)]);
  assert.equal(calls, 1);
  assert.equal(one.threadId, threadId);
  assert.equal(two.url, `codex://threads/${threadId}`);
  const saved = await store.read();
  assert.equal(saved.memberships.primaryAssignments[threadId], 'course');
  assert.deepEqual(saved.timeline.tasks[0].sessionIds, [threadId]);
  assert.deepEqual(saved.overview.projectOrderIds, ['other', 'course']);
  const restarted = new SessionCreationService({ store, create, connect });
  assert.equal((await restarted.launch(request)).threadId, threadId);
  assert.equal(calls, 1);
  assert.deepEqual(await store.read(), saved);
  const recoveredReceipt = await service.read(request.requestId);
  recoveredReceipt.phase = 'created';
  recoveredReceipt.linked = false;
  await service.save(request.requestId,recoveredReceipt);
  assert.equal((await restarted.launch(request)).threadId,threadId);
  assert.equal(calls,1);
  await assert.rejects(restarted.launch({ ...request, workstreamId: 'other' }));
}));

test('an uncertain native response cannot be retried into duplicate sessions', () => fixture(async ({ store }) => {
  let calls = 0;
  const service = new SessionCreationService({ store, create: async (_, remember) => { calls++; await remember({phase:'starting'}); throw new Error('connection lost'); } });
  const request = { workstreamId: 'course', requestId: crypto.randomUUID() };
  await assert.rejects(service.launch(request), /connection lost/);
  const restarted = new SessionCreationService({ store, create: service.create });
  await assert.rejects(restarted.launch(request), { code: 'session_creation_needs_new_request' });
  assert.equal(calls, 1);
  assert.deepEqual((await store.read()).memberships.primaryAssignments, {});
  await assert.rejects(restarted.launch({ ...request, requestId: crypto.randomUUID() }), /connection lost/);
  assert.equal(calls, 2, 'a fresh explicit request starts a new attempt');
}));

test('normal creation verifies saved history without booting a second runtime; unreadable history is never published', () => fixture(async ({ project, store }) => {
  const methods=[];
  const service=new SessionCreationService({store,
    create:async()=>({id:threadId,projectId:'native-course',cwd:project}),
    connect:async run=>run(async(method,params)=>{
      methods.push(method);
      assert.equal(method,'thread/read');
      assert.equal(params.includeTurns,true);
      throw new Error('saved history cannot be read');
    }),
  });
  await assert.rejects(service.launch({requestId:crypto.randomUUID(),workstreamId:'course'}),/saved history cannot be read/);
  assert.deepEqual(methods,['thread/read']);
  assert.deepEqual((await store.read()).memberships.primaryAssignments,{});
}));

test('native creation refuses a different cwd or project, without injecting a message or opening a fallback', () => fixture(async ({ project }) => {
  for (const wrong of [{ cwd: tmpdir(), projectId: 'native-course' }, { cwd: project, projectId: 'other' }]) {
    const methods = [];
    const connect = async (run) => run(async (method, params) => {
      methods.push(method);
      if (method === 'project/list') return { data: [{ id: 'native-course', name: 'Course', roots: [{ path: project }] }] };
      if (method === 'thread/start') {
        assert.deepEqual(params, { cwd: project, projectId: 'native-course', ephemeral: false, historyMode: 'legacy' });
        return { thread: { id: threadId, ...wrong } };
      }
      throw new Error('Unexpected method');
    });
    await assert.rejects(createNativeSession({ root: project, title: 'Course' }, async () => {}, connect), /did not keep/);
    assert.deepEqual(methods, ['project/list', 'thread/start']);
  }
}));

test('a project changed during creation cannot receive the new session', () => fixture(async ({ project, store }) => {
  const state = await store.read();
  state.workstreams.projectRoots.course = tmpdir();
  await store.replace(state, { expectedRevision: state.revision, mutationId: crypto.randomUUID() });
  await assert.rejects(store.attachCreatedSession('course', threadId, { projectRoot: project }), /Project changed/);
  assert.deepEqual((await store.read()).memberships.primaryAssignments, {});
}));

test('only an owned provisional title is completed from the first real message, once', () => fixture(async ({ project, store }) => {
  const names = [];
  const service = new SessionCreationService({ store,
    create: async () => ({id:threadId,projectId:'native-course',cwd:project}),
    connect: async (run) => run(async (method, params) => {
      if (method === 'thread/read') { assert.equal(params.includeTurns,true); return {thread:{id:threadId,projectId:'native-course',cwd:project}}; }
      assert.equal(method,'thread/name/set'); names.push(params);
    }),
  });
  await service.launch({workstreamId:'course',requestId:crypto.randomUUID()});
  const threads = [
    {id:'not-owned',name:'New session',preview:'Do not rename this'},
    {id:threadId,name:'New session',preview:'Find the assignment proposal'},
  ];
  await service.refreshTitles(threads);
  await service.refreshTitles(threads);
  assert.deepEqual(names,[{threadId,name:'Find the assignment proposal'}]);
}));

test('a delayed or empty rollout is awaited; storage paths are never shown as raw errors', async () => {
  let attempts = 0;
  await waitForSessionFile('/private/session.jsonl', {
    inspect: async () => {
      attempts++;
      if (attempts < 3) throw Object.assign(new Error('private path'), {code:'ENOENT'});
      return {isFile:()=>true,size:attempts === 3 ? 0 : 42};
    },
    pause:async () => {},
  });
  assert.equal(attempts,4);
  await assert.rejects(waitForSessionFile('/private/session.jsonl', {
    inspect:async () => {throw Object.assign(new Error('private path'),{code:'ENOENT'});},timeout:0,
  }), (error) => !error.message.includes('/private/') && !error.message.includes('ENOENT'));
});

test('the native connection drains queued persistence before it shuts down', () => fixture(async ({root}) => {
  const executable=join(root,'native-fixture.mjs');
  const marker=join(root,'flushed');
  await writeFile(executable,`#!/usr/bin/env node\nimport {createInterface} from 'node:readline';import {writeFileSync} from 'node:fs';\nconst input=createInterface({input:process.stdin});input.on('line',line=>{const m=JSON.parse(line);if(m.id)process.stdout.write(JSON.stringify({id:m.id,result:{}})+'\\n');});input.on('close',()=>setTimeout(()=>{writeFileSync(process.env.AT_RPC_EXIT_MARKER,'saved');process.exit(0)},60));\n`);
  await chmod(executable,0o700);
  await withCodexAppServer(async () => {}, {executable,env:{...process.env,AT_RPC_EXIT_MARKER:marker}});
  assert.equal(await readFile(marker,'utf8'),'saved');
}));

test('a failed empty launch is replaced only after native resume confirms no rollout, and its broken entry is hidden', () => fixture(async ({project,store}) => {
  const old='22222222-2222-4222-8222-222222222222';
  const requestId=crypto.randomUUID();
  let creates=0;
  const service=new SessionCreationService({store,
    create:async () => {creates++;return {id:threadId,projectId:'native-course',cwd:project};},
    connect:async run=>run(async(method,params)=>{
      if(params.threadId===old && method==='thread/resume')throw new Error(`no rollout found for thread id ${old}`);
      return {thread:{id:params.threadId,projectId:'native-course',cwd:project,preview:'',status:{type:'notLoaded'}}};
    }),
  });
  await service.save(requestId,{requestId,workstreamId:'course',taskId:null,root:project,title:'Course',threadId:old,projectId:'native-course',phase:'created'});
  const result=await service.launch({requestId,workstreamId:'course'});
  assert.equal(result.threadId,threadId);
  assert.equal(creates,1);
  assert.deepEqual((await service.read(requestId)).supersededThreadIds,[old]);
  const displayed=await service.filterSnapshot({threads:[{id:old,state:'stale'},{id:threadId,state:'stale'},{id:'unrelated',state:'running'}]});
  assert.deepEqual(displayed.threads.map(t=>t.id),[threadId,'unrelated']);
}));

const native = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex';
test('the real native protocol persists an empty chat in the explicit project, without running a turn', { skip: !existsSync(native) }, () => fixture(async ({ root, project, store }) => {
  const codexHome = join(root, 'codex-fixture');
  await mkdir(codexHome);
  const connect = (run) => withCodexAppServer(run, { executable: native, env: { ...process.env, CODEX_HOME: codexHome } });
  const nativeProject = await connect(async (request) => (await request('project/create', {
    name: 'Course', roots: [{ path: project }], idempotencyKey: crypto.randomUUID(),
  })).project);
  const thread = await createNativeSession({ root: project, title: 'Course', provisionalName: 'New session' }, async () => {}, connect);
  assert.equal(thread.projectId, nativeProject.id);
  assert.equal(thread.historyMode,'legacy');
  assert.equal(await realpath(thread.cwd), await realpath(project));
  await access(thread.path);
  const stored = await connect(async (request) => (await request('thread/resume', { threadId: thread.id, excludeTurns:true })).thread);
  assert.equal(stored.id, thread.id);
  assert.equal(stored.projectId, nativeProject.id);
  const rollout = await readFile(thread.path, 'utf8');
  assert.doesNotMatch(rollout, /"type":"task_started"/);
  assert.doesNotMatch(rollout, /"role":"user"/);
  const readable=await connect(async request=>(await request('thread/read',{threadId:thread.id,includeTurns:true})).thread);
  assert.equal(readable.id,thread.id);
  assert.deepEqual(readable.turns,[]);
  // Reproduce the original phantom-metadata failure inside this isolated home.
  // A database row alone must never satisfy the faster verification path.
  await rename(thread.path,`${thread.path}.test-held`);
  const metadata=await connect(async request=>(await request('thread/read',{threadId:thread.id})).thread);
  assert.equal(metadata.id,thread.id);
  const service=new SessionCreationService({store,connect,create:async()=>thread});
  await assert.rejects(service.launch({requestId:crypto.randomUUID(),workstreamId:'course'}));
  assert.deepEqual((await store.read()).memberships.primaryAssignments,{});
}));
