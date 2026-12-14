import assert from "node:assert/strict";
import test from "node:test";
import { orderMarksByPosition } from "../app/mark-order";

test("orders notes and highlights by passage position, with stable ties", () => {
  const marks = [
    { id: "later paragraph", segments: [{ paragraphIndex: 2, start: 0, end: 5 }] },
    { id: "later in first paragraph", segments: [{ paragraphIndex: 0, start: 20, end: 30 }] },
    { id: "first passage", segments: [{ paragraphIndex: 0, start: 3, end: 8 }] },
    { id: "same start", segments: [{ paragraphIndex: 0, start: 3, end: 12 }] },
    { id: "missing position", segments: [] },
  ];
  assert.deepEqual(orderMarksByPosition(marks).map((mark) => mark.id), [
    "first passage", "same start", "later in first paragraph", "later paragraph", "missing position",
  ]);
  assert.equal(marks[0].id, "later paragraph");
});
