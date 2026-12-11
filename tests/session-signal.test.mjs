import test from 'node:test';
import assert from 'node:assert/strict';
import { sessionSignal } from '../app/lib/session-signal.ts';

test('unread flags cannot hide active work or a request for user input', () => {
  for (const unread of [false,true]) {
    assert.deepEqual(sessionSignal('waiting',unread),{kind:'needs-you',label:'Needs you',tone:'orange'});
    assert.deepEqual(sessionSignal('running',unread),{kind:'running',label:'Running',tone:'blue'});
  }
});
test('read results recede while unread results remain visibly actionable', () => {
  assert.deepEqual(sessionSignal('completed',false),{kind:'ready',label:'Result ready',tone:'muted'});
  assert.deepEqual(sessionSignal('completed',true),{kind:'unread',label:'Unread result',tone:'green'});
  assert.equal(sessionSignal('stale',true).kind,'unread');
});
test('unknown activity is not presented as a completed result', () => {
  assert.deepEqual(sessionSignal('stale',false),{kind:'unknown',label:'Unknown',tone:'muted'});
  assert.equal(sessionSignal('unrecognised',false).kind,'unknown');
});
