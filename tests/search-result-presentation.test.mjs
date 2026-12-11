import test from 'node:test';
import assert from 'node:assert/strict';
import { highlightParts, readableSearchTitle, searchQuote, mentionedSearchDate, formatSearchPassage } from '../app/lib/search-result-presentation.ts';

test('highlights literal query words while preserving source text and escaping no HTML through markup', () => {
  const source='WHS Report costs 7000+; <script>alert(1)</script>. WHS again.';
  const parts=highlightParts(source,'whs 7000+ report');
  assert.equal(parts.map(p=>p.text).join(''),source);
  assert.deepEqual(parts.filter(p=>p.match).map(p=>p.text),['WHS','Report','7000','WHS']);
  assert.equal(highlightParts('WHS.new','.*(new)').map(p=>p.text).join(''),'WHS.new');
});
test('a misleading original URL or attachment header yields a topic title without changing a useful saved title', () => {
  assert.equal(readableSearchTitle('https://learn.chatgpt.com/','此对话确认了2026年4月24日完成了 WHS report'),'2026年4月24日完成了 WHS report');
  assert.equal(readableSearchTitle('# Files mentioned by the user:','WHS draft'),'WHS draft');
  assert.equal(readableSearchTitle('My report draft','Other topic'),'My report draft');
});
test('only an explicitly printed valid date is displayed, independent of archive modification dates', () => {
  assert.equal(mentionedSearchDate('WeChat 2026/10/30 12:36 received materials'),'30 Oct 2026');
  assert.equal(mentionedSearchDate('4 月 24 日完成 report'),'24 Apr');
  assert.equal(mentionedSearchDate('2026年2月31日'),null);
  assert.equal(mentionedSearchDate('last week, latest report'),null);
});
test('visible quote keeps topic words and removes markdown scaffolding while original data remains separate', () => {
  assert.equal(searchQuote('…n HK.docx>) 5. **Finalized WHS report** [file](</local/report.docx>)','WHS'),'…5. Finalized WHS report file');
  const quote=searchQuote('x'.repeat(500)+' WHS report '+'z'.repeat(500),'WHS',120);
  assert.match(quote,/WHS report/); assert.ok(quote.length<=122);
  assert.equal(formatSearchPassage('Jet\\ 2026/10/30\\ \\ Chris\\ okay'),'Jet\n2026/10/30\n\nChris\nokay');
});
