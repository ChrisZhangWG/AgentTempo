import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {CoreStore} from '../scripts/agenttempo-core/store.mjs';
import {coreToPageSlices,pageSlicesToCore,reconcileSessionOrderByWorkstream} from '../app/lib/legacy-local-state.ts';
import {sessionPromotionProject} from '../app/lib/session-project-routing.ts';

async function fixture(t) {
  const rootDir=await mkdtemp(join(tmpdir(),'at-session-move-'));
  t.after(()=>rm(rootDir,{recursive:true,force:true}));
  const store=new CoreStore({rootDir});
  const state=await store.read();
  state.workstreams.items=['a','b','c'].map(id=>({id,title:id,subtitle:'Local'}));
  state.memberships.primaryAssignments={session:'a'};
  state.memberships.manual={session:['a'],other:['a','c']};
  state.timeline.tasks=[{id:'task',workstreamId:'a',title:'Task',completed:false,sessionIds:['session','other']}];
  state.overview.selectedThreads={a:['session','other'],b:['kept']};
  state.overview.sessionOrderByWorkstream=structuredClone(state.overview.selectedThreads);
  state.overview.projectOrderIds=['a','b','c'];
  state.overview.projectLanes={a:'focus',b:'focus',c:'on-deck'};
  state.attention.unreadSince={session:42};
  await store.replace(state,{expectedRevision:0,mutationId:'setup'});
  return {store,rootDir};
}

test('cross-project move commits source removal, target placement and ownership in one revision',async t=>{
  const {store,rootDir}=await fixture(t);
  const before=await store.read();
  const moved=await store.moveSession('session','a','b',{mutationId:'move'});
  assert.equal(moved.revision,before.revision+1);
  assert.deepEqual(moved.memberships.manual.session,['b']);
  assert.equal(moved.memberships.primaryAssignments.session,'b');
  assert.deepEqual(moved.overview.selectedThreads.a,['other']);
  assert.deepEqual(moved.overview.selectedThreads.b,['kept','session']);
  assert.deepEqual(moved.overview.sessionOrderByWorkstream.b,['kept','session']);
  assert.deepEqual(moved.timeline.tasks[0].sessionIds,['other']);
  assert.deepEqual(moved.attention,before.attention);
  assert.deepEqual(moved.memberships.manual.other,['a','c']);
  assert.deepEqual(moved.overview.projectOrderIds,before.overview.projectOrderIds);
  const reopened=await new CoreStore({rootDir}).read();
  assert.deepEqual(reopened,moved);
  assert.equal(sessionPromotionProject('/old/root',[],new Set(['b']),'b',reopened.workstreams.items,{}),'b');
});

test('retrying a move is idempotent, and an outdated drag cannot undo a later move',async t=>{
  const {store}=await fixture(t);
  const moved=await store.moveSession('session','a','b',{mutationId:'first'});
  assert.deepEqual(await store.moveSession('session','a','b',{mutationId:'retry'}),moved);
  await store.moveSession('session','b','c',{mutationId:'later'});
  await assert.rejects(store.moveSession('session','a','b',{mutationId:'stale'}),/placement changed/);
  const final=await store.read();
  assert.deepEqual(final.memberships.manual.session,['c']);
  assert.equal(final.memberships.primaryAssignments.session,'c');
  await assert.rejects(store.replace(moved,{expectedRevision:moved.revision,mutationId:'old-page'}),e=>e.code==='REVISION_CONFLICT');
});

test('custom session order survives Core normalization, page hydration and reload',async t=>{
  const {store,rootDir}=await fixture(t);
  const state=await store.read();
  state.overview.sessionSortByWorkstream={a:'custom'};
  state.overview.sessionOrderByWorkstream.a=['other','session'];
  await store.replace(state,{expectedRevision:state.revision,mutationId:'custom-order'});
  const reopened=await new CoreStore({rootDir}).read();
  const slices=coreToPageSlices(reopened);
  assert.deepEqual(slices.overviewSessionSortByWorkstream,{a:'custom'});
  const snapshot=pageSlicesToCore({...slices,autoRouteKnownThreadIds:slices.autoRouteKnownThreadIds,notificationMode:'quiet',notificationVolume:0,sentMessageSound:false,pendingSessionIntent:null});
  assert.deepEqual(snapshot.overview.sessionSortByWorkstream,{a:'custom'});
  assert.deepEqual(snapshot.overview.sessionOrderByWorkstream.a,['other','session']);
});

test('new arrivals cannot displace the chosen first two in saved order',()=>{
  const members=new Map([['new',new Set(['a'])],['first',new Set(['a'])],['second',new Set(['a'])]]);
  assert.deepEqual(reconcileSessionOrderByWorkstream({a:['first','second']},['a'],members),{a:['first','second','new']});
});
