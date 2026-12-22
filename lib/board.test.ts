import assert from "node:assert/strict";
import { test } from "node:test";
import { parseBoard } from "./board";

const ink = { id: "d1", type: "ink", saveId: null, text: '{"v":1}', x: 0, y: 0, w: 10, h: 10, z: 1 };

test("accepts drawings and keeps their strokes", () => {
  assert.deepEqual(parseBoard({ items: [ink] }).items, [ink]);
});

test("rejects drawings that are empty, oversized or tied to a save", () => {
  for (const bad of [{ text: null }, { text: "" }, { text: "x".repeat(200_001) }, { saveId: "s1" }]) {
    assert.throws(() => parseBoard({ items: [{ ...ink, ...bad }] }));
  }
});
