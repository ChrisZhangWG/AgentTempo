import assert from 'node:assert/strict';
import test from 'node:test';
import { projectDropTarget, previewSessions, sessionsInSavedOrder, reorderSessionIds, restoreItemPosition, shelfMorphProgress, shelfProjectsInOrder } from '../app/lib/studio-board.ts';

const cards = [
  {id:'a',left:0,top:0,width:260,height:264},
  {id:'b',left:280,top:0,width:260,height:264},
  {id:'c',left:560,top:0,width:260,height:264},
  {id:'d',left:0,top:284,width:260,height:264},
];
test('grid insertion uses visual edges without counting the source twice',()=>{
  assert.deepEqual(projectDropTarget(cards,'c',10,100),{index:0,targetId:'a',edge:'before'});
  assert.deepEqual(projectDropTarget(cards,'a',535,100),{index:1,targetId:'b',edge:'after'});
  assert.deepEqual(projectDropTarget(cards,'a',800,100),{index:2,targetId:'c',edge:'after'});
  assert.equal(projectDropTarget(cards,'a',130,100),null);
});
test('grid gaps, new rows, empty lanes and one-column lists have deterministic destinations',()=>{
  assert.deepEqual(projectDropTarget(cards,'b',20,300),{index:2,targetId:'d',edge:'before'});
  assert.deepEqual(projectDropTarget(cards,'b',230,550),{index:3,targetId:'d',edge:'after'});
  assert.deepEqual(projectDropTarget([], 'a',0,0),{index:0,targetId:'',edge:'before'});
  const vertical=[cards[0],{...cards[1],left:0,top:284}];
  assert.deepEqual(projectDropTarget(vertical,'external',250,10),{index:0,targetId:'a',edge:'before'});
  assert.deepEqual(projectDropTarget(vertical,'external',10,220),{index:1,targetId:'a',edge:'after'});
});
test('compact previews keep saved positions regardless of running, waiting, unread or recency',()=>{
  const input=[{id:'old',state:'completed',recencyAt:1},{id:'recent',state:'completed',recencyAt:9},{id:'running',state:'running'},{id:'waiting',state:'waiting'}];
  assert.deepEqual(previewSessions(input).map(x=>x.id),['old','recent']);
  input[0].state='waiting'; input[1].recencyAt=100;
  assert.deepEqual(previewSessions(input).map(x=>x.id),['old','recent']);
});
test('large histories stay bounded and undo preserves unrelated new items',()=>{
  const history=Array.from({length:300},(_,i)=>({id:`s${i}`,state:'completed',recencyAt:i}));
  assert.deepEqual(previewSessions(history).map(x=>x.id),['s0','s1']);
  assert.deepEqual(restoreItemPosition(['b','a','new','c'],['a','b','c'],'a'),['a','b','new','c']);
  assert.deepEqual(restoreItemPosition(['b','new','c','a'],['b','a','c'],'a'),['b','new','a','c']);
});

test('folder priority stays ahead of arrivals without changing ordinary order',()=>{
  const projects=['new','a','b','c'].map(id=>({id}));
  assert.deepEqual(shelfProjectsInOrder(projects,['new','a','b','c'],['b','a']).map(p=>p.id),['b','a','new','c']);
  assert.deepEqual(shelfProjectsInOrder(projects,['new','a','b','c'],['b','absent']).map(p=>p.id),['b','new','a','c']);
  assert.deepEqual(shelfProjectsInOrder(projects,['new','a','b','c'],[]).map(p=>p.id),['new','a','b','c']);
});
test('card to folder conversion is continuous and clamped near the shelf',()=>{
  assert.equal(shelfMorphProgress(400,100),0);
  assert.equal(shelfMorphProgress(175,100),.5);
  assert.equal(shelfMorphProgress(100,100),1);
  assert.equal(shelfMorphProgress(0,100),1);
});

test('expanded and collapsed views share one durable order through live status changes', () => {
  const order=['a','b','c'];
  const live=[{id:'c',state:'waiting',recencyAt:999}, {id:'a',state:'completed',recencyAt:1}, {id:'b',state:'running',recencyAt:30}];
  const displayed=sessionsInSavedOrder(live,order);
  assert.deepEqual(displayed.map(t=>t.id),order);
  assert.deepEqual(previewSessions(displayed).map(t=>t.id),['a','b']);
  assert.equal(displayed[0],live[1]);
  live[2].state='completed';live[1].state='waiting';
  assert.deepEqual(sessionsInSavedOrder(live.slice().reverse(),order).map(t=>t.id),order);
});

test('newcomers append and temporarily missing rows retain their saved positions when they return', () => {
  const order=['a','b','c'];
  const live=[{id:'new',state:'waiting'}, {id:'c',state:'running'}, {id:'a',state:'completed'}];
  assert.deepEqual(sessionsInSavedOrder(live,order).map(t=>t.id),['a','c','new']);
  assert.deepEqual(sessionsInSavedOrder([...live,{id:'b',state:'running'}],order).map(t=>t.id),['a','b','c','new']);
});

test('a manual drop moves exactly one session and preserves hidden rows and all other positions', () => {
  const order=['hidden','a','b','c','other'];
  assert.deepEqual(reorderSessionIds(order,'c','a','before'),['hidden','c','a','b','other']);
  assert.deepEqual(reorderSessionIds(order,'a','c','after'),['hidden','b','c','a','other']);
  assert.equal(reorderSessionIds(order,'a','a','before'),order);
  assert.equal(reorderSessionIds(order,'missing','a','after'),order);
  assert.deepEqual(order,['hidden','a','b','c','other']);
});

test('a stored project can enter between cards or after the entire board from any column', () => {
  assert.equal(projectDropTarget(cards, 'stored', 300, 100).index, 1);
  for (const x of [20, 390, 740]) {
    assert.equal(projectDropTarget(cards, 'stored', x, 600).index, cards.length);
    assert.equal(projectDropTarget(cards, 'a', x, 600).index, cards.length - 1);
  }
  assert.equal(projectDropTarget([cards[0]], 'a', 20, 600), null);
});
