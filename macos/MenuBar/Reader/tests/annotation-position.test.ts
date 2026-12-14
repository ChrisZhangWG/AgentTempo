import assert from "node:assert/strict";
import test from "node:test";
import { fitAnnotationPopover } from "../app/annotation-position";

test("a selection at the bottom or sides cannot clip the annotation controls", () => {
  const viewport = { left: 0, top: 0, width: 640, height: 420 };
  for (const anchor of [{ left: 12, top: 395 }, { left: 630, top: 410 }, { left: 320, top: -20 }]) {
    const result = fitAnnotationPopover(anchor, { width: 430, height: 220 }, viewport);
    assert.ok(result.left - 215 >= 14);
    assert.ok(result.left + 215 <= 626);
    assert.ok(result.top >= 14);
    assert.ok(result.top + 220 <= 406);
  }
});

test("resizing a comment and shrinking the visible viewport keep the panel reachable", () => {
  const viewport = { left: 20, top: 120, width: 320, height: 240 };
  const result = fitAnnotationPopover({ left: 310, top: 300 }, { width: 430, height: 400 }, viewport);
  assert.deepEqual(result, { left: 180, top: 134, maxWidth: 292, maxHeight: 212 });
});

test("a panel with enough room stays at the selected passage", () => {
  const result = fitAnnotationPopover({ left: 500, top: 180 }, { width: 430, height: 190 }, { left: 0, top: 0, width: 1200, height: 800 });
  assert.equal(result.left, 500);
  assert.equal(result.top, 180);
});
