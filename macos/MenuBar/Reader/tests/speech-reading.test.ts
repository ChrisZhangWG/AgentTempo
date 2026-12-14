import assert from "node:assert/strict";
import test from "node:test";
import { buildSpeechChunks, buildSpeechSegments } from "../app/speech-reading";

test("reading from a clicked position preserves offsets across paragraphs", () => {
  const paragraphs = ["First sentence. Second sentence!", "下一段。继续读。"];
  const segments = buildSpeechSegments(paragraphs, [
    { paragraphIndex: 0, start: 16, end: paragraphs[0].length },
    { paragraphIndex: 1, start: 0, end: paragraphs[1].length },
  ]);
  assert.equal(segments.map((segment) => segment.text).join(""), "Second sentence!下一段。继续读。");
  for (const segment of segments) assert.equal(paragraphs[segment.paragraphIndex].slice(segment.start, segment.end), segment.text);
});

test("several sentences in a selected paragraph are spoken together with traceable offsets", () => {
  const paragraphs = ["Before. First sentence. Second sentence! After."];
  const chunks = buildSpeechChunks(paragraphs, [{ paragraphIndex: 0, start: 8, end: 40 }]);
  assert.equal(chunks.length, 1);
  assert.equal(chunks[0].text, "First sentence. Second sentence!");
  assert.deepEqual(chunks[0].sentences.map((sentence) => sentence.text), ["First sentence. ", "Second sentence!"]);
  for (const sentence of chunks[0].sentences) assert.equal(paragraphs[0].slice(sentence.start, sentence.end), sentence.text);
});

test("long passages split safely and preserve all selected text", () => {
  const text = "😀".repeat(251) + "结束。";
  const chunks = buildSpeechChunks([text], [{ paragraphIndex: 0, start: 0, end: text.length }]);
  assert.equal(chunks.map((chunk) => chunk.text).join(""), text);
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every((chunk) => !/[\uD800-\uDBFF]$/.test(chunk.text)));
});

test("online voice keeps a mixed-language passage together for one speaker", () => {
  const text = "现在讨论 MiC EOS 和 Discussion。第二句继续。";
  const chunks = buildSpeechChunks([text], [{ paragraphIndex: 0, start: 0, end: text.length }]);
  assert.equal(chunks.length, 1);
  assert.equal(chunks[0].text, text);
  assert.equal(chunks[0].sentences.length, 2);
});

test("selected mixed-language text respects exact selection boundaries", () => {
  const text = "前文 MiC and EOS 机制 后文";
  const chunks = buildSpeechChunks([text], [{ paragraphIndex: 0, start: 3, end: 16 }]);
  assert.equal(chunks.map((chunk) => chunk.text).join(""), text.slice(3, 16));
  assert.equal(chunks.length, 1);
});

test("reading a selection stops at its exact end", () => {
  const paragraphs = ["Before. Selected sentence. After."];
  const segments = buildSpeechSegments(paragraphs, [{ paragraphIndex: 0, start: 8, end: 26 }]);
  assert.equal(segments.map((segment) => segment.text).join(""), "Selected sentence.");
  assert.equal(segments.at(-1)?.end, 26);
});
