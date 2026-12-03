import assert from "node:assert/strict";
import test from "node:test";
import { embedVisual, embedVisualQuery } from "./embed";
import { visualQueryVariants } from "./visual-query";

const vector = (value: number) => Array<number>(1024).fill(value);

test("design paraphrases keep the user's words and preserve exclusions", () => {
  for (const query of ["dark mode UI", "hand-drawn aesthetic", "Japandi room", "architecture", "warm interior"]) {
    const variants = visualQueryVariants(query);
    assert.equal(variants[0], query);
    assert.equal(variants.length, 3);
    assert.ok(variants.every(text => text.includes(query) && text.length <= 500));
  }
  for (const query of ["cat", "dark mode UI without red", "not hand-drawn", "don't show Japandi", "warm -red"]) {
    assert.deepEqual(visualQueryVariants(query), [query]);
  }
  const conversational = "Could you find me something that feels like a charcoal dashboard with pale text?";
  assert.deepEqual(visualQueryVariants(conversational), [
    conversational,
    "a charcoal dashboard with pale text?",
    "Visual reference of a charcoal dashboard with pale text?",
  ]);
  const freeform = "washed coral against weathered stone";
  assert.deepEqual(visualQueryVariants(freeform), [freeform, `Visual reference of ${freeform}`]);
  assert.deepEqual(visualQueryVariants(""), []);
  assert.deepEqual(visualQueryVariants("a".repeat(501)), []);
  assert.deepEqual(visualQueryVariants(`dark mode UI ${"x".repeat(486)}`), [`dark mode UI ${"x".repeat(486)}`]);
});

test("one batch embeds query variants, caches complete results, and retries provider failures", async (t) => {
  const previous = process.env.VOYAGE_API_KEY;
  t.after(() => {
    if (previous === undefined) delete process.env.VOYAGE_API_KEY;
    else process.env.VOYAGE_API_KEY = previous;
  });
  process.env.VOYAGE_API_KEY = "fixture";
  let calls = 0;
  let mode: "good" | "partial" | "partial-variant" | "bad" = "good";
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const req = new Request(input, init);
    assert.equal(new URL(req.url).hostname, "api.voyageai.com");
    const body = await req.json() as { input_type: string; inputs: { content: { type: string; text?: string; image_base64?: string }[] }[] };
    calls++;
    if (body.input_type === "document") {
      assert.equal(body.inputs.length, 1);
      assert.equal(body.inputs[0].content[0].type, "image_base64");
      return Response.json({ data: [{ index: 0, embedding: vector(1) }] });
    }
    assert.equal(body.input_type, "query");
    if (body.inputs[0].content[0].text === "dark mode UI") {
      assert.deepEqual(body.inputs.map(input => input.content[0].text), visualQueryVariants("dark mode UI"));
    }
    if (mode === "bad") return Response.json({ error: "fixture" }, { status: 429 });
    const data = body.inputs.map((_, index) => ({ index, embedding: vector(index + 1) })).reverse();
    if (mode === "partial") data.pop();
    if (mode === "partial-variant") data.shift();
    return Response.json({ data });
  });

  const [first, concurrent] = await Promise.all([embedVisualQuery("dark mode UI"), embedVisualQuery("dark mode UI")]);
  assert.equal(calls, 1);
  assert.deepEqual(first, concurrent);
  assert.deepEqual(first.map(v => [v.vector[0], v.weight]), [[1, 1], [2, 0.92], [3, 0.92]]);
  assert.equal((await embedVisualQuery("cat")).length, 1);
  assert.equal(calls, 2);
  assert.deepEqual(await embedVisual({ image: { bytes: new Uint8Array([1]), mediaType: "image/png" } }), vector(1));
  assert.equal(calls, 3);

  mode = "bad";
  assert.deepEqual(await embedVisualQuery("hand drawn"), []);
  mode = "partial";
  assert.deepEqual(await embedVisualQuery("hand drawn"), []);
  mode = "partial-variant";
  assert.equal((await embedVisualQuery("hand drawn")).length, 2);
  mode = "good";
  assert.equal((await embedVisualQuery("hand drawn")).length, 3);
  assert.equal(calls, 7);
  delete process.env.VOYAGE_API_KEY;
  assert.deepEqual(await embedVisualQuery("dark mode UI"), []);
});
