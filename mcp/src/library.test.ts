import assert from "node:assert/strict";
import { test } from "node:test";
import { lookup, parseSnapshot } from "./library.js";

const snapshot = parseSnapshot({
  refs: [
    { id: "u-fbe4ceaf-a9be-42dd-8c65-37751aff70a8", kind: "note", title: "Note", body: "I like these gradients", source: "Note", tags: ["added"], color: "#fff", w: 1, h: 1 },
    { id: "u-441c5ec7-0000-0000-0000-000000000001", kind: "image", title: "Rectangle 28", source: "Upload", tags: ["added", "warm"] },
    { id: "u-441c5ec7-0000-0000-0000-000000000002", kind: "image", title: "Twin", source: "figma.com", url: "https://figma.com/x" },
  ],
  boards: JSON.stringify({ version: 1, boards: [{ id: "board-1", name: "Mood" }], items: { "board-1": [{ refId: "u-fbe4ceaf-a9be-42dd-8c65-37751aff70a8" }] } }),
});

test("resolves a short id to a compact reference without the automatic noise", () => {
  assert.deepEqual(lookup(snapshot, "u-fbe4ceaf"), { id: "u-fbe4ceaf-a9be-42dd-8c65-37751aff70a8", kind: "note", text: "I like these gradients" });
});

test("resolves a board to one line per item", () => {
  assert.deepEqual(lookup(snapshot, "board-1"), { id: "board-1", kind: "board", name: "Mood", items: ['u-fbe4ceaf note "I like these gradients"'] });
});

test("says when an id is unknown, too short or ambiguous", () => {
  assert.match((lookup(snapshot, "u-00000000") as { error: string }).error, /not found/);
  assert.match((lookup(snapshot, "u-44") as { error: string }).error, /not found/);
  assert.match((lookup(snapshot, "u-441c5ec7") as { error: string }).error, /matches 2/);
});
