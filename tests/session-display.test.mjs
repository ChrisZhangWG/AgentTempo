import test from "node:test";
import assert from "node:assert/strict";
import { sessionDisplayTitle, readableSessionText } from "../app/lib/session-display.ts";

test("display fallback preserves a human title and never mutates session identity or data", () => {
  const original = { id: "abc", name: "Review catalog results", currentTask: "New task" };
  assert.equal(sessionDisplayTitle(original), original.name);
  assert.deepEqual(original, { id: "abc", name: "Review catalog results", currentTask: "New task" });
});
test("attachment-generated names fall back to actual task text", () => {
  assert.equal(sessionDisplayTitle({ name: "# Files mentioned by the user: ## codex-clipboard-1234", currentTask: "不是 我要去给 claude 网页版的 不能访问我的电脑" }), "不是 我要去给 claude 网页版的 不能访问我的电脑");
  assert.equal(sessionDisplayTitle({ name: "# Files mentioned by the user:", preview: "# Files mentioned by the user:\n## codex-clipboard-123.png: /tmp/codex-clipboard-123.png\nImage attachment: true\n## My request:\nReview this layout" }), "Review this layout");
});
test("metadata-only content does not become an invented title", () => {
  assert.equal(sessionDisplayTitle({ name: "<environment_context>private path</environment_context>" }), "Untitled session");
  assert.equal(readableSessionText("Keep my own words, punctuation, and spacing."), "Keep my own words, punctuation, and spacing.");
});
