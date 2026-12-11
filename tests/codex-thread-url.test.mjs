import test from 'node:test';
import assert from 'node:assert/strict';
import { codexThreadUrl } from '../app/lib/codex-thread-url.ts';
test('remote links carry host identity while local links remain unchanged',()=>{
  assert.equal(codexThreadUrl({id:'abc'}),'codex://threads/abc');
  const link=new URL(codexThreadUrl({id:'abc',hostId:'remote-ssh-discovered:windows'}));
  assert.equal(link.searchParams.get('hostId'),'remote-ssh-discovered:windows');
});
