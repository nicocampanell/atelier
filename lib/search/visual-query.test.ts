import assert from "node:assert/strict";
import test from "node:test";
import { embedVisual, embedVisualQuery } from "./embed";
import { calibrateVisual } from "./score";
import { MAX_VISUAL_VARIANTS, visualQueryVariants } from "./visual-query";

const vector = (value: number) => Array<number>(1024).fill(value);

test("loose design terms expand into several visual phrasings that keep the user's words first", () => {
  for (const query of ["dark mode UI", "hand-drawn aesthetic", "Japandi room", "architecture", "warm interior", "glassmorphism", "brutalist poster", "moody cinematic food"]) {
    const variants = visualQueryVariants(query);
    assert.equal(variants[0], query);
    assert.ok(variants.length >= 3 && variants.length <= MAX_VISUAL_VARIANTS, `${query}: ${variants.length}`);
    assert.ok(variants.every(text => text.length <= 500));
    assert.equal(new Set(variants).size, variants.length);
  }
  assert.ok(visualQueryVariants("dark mode UI").some(v => v.includes("charcoal")));
  assert.ok(visualQueryVariants("hand-drawn aesthetic").some(v => v.includes("sketchbook") && !/aesthetic/i.test(v.split(". ")[0] ?? "") || v.includes("sketchbook")));
  assert.ok(visualQueryVariants("Japandi room").some(v => v.includes("natural wood")));
  // Unknown vocabulary is still broadened with generic templates.
  assert.ok(visualQueryVariants("washed coral against weathered stone").length >= 3);
  // A specific short object stays close to its literal meaning.
  assert.deepEqual(visualQueryVariants("cat"), ["cat", "A photo or image of cat"]);
  for (const query of ["dark mode UI without red", "not hand-drawn", "don't show Japandi", "warm -red"]) {
    assert.deepEqual(visualQueryVariants(query), [query]);
  }
  const conversational = "Could you find me something that feels like a charcoal dashboard with pale text?";
  const variants = visualQueryVariants(conversational);
  assert.equal(variants[0], conversational);
  assert.ok(variants.includes("a charcoal dashboard with pale text?"));
  assert.deepEqual(visualQueryVariants(""), []);
  assert.deepEqual(visualQueryVariants("a".repeat(501)), []);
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
  assert.equal(first.length, 2, "the literal query plus the centroid of its phrasings");
  assert.deepEqual(first.map(v => v.weight), [1, 1]);
  assert.equal(first[0].vector[0], 1);
  assert.ok(Math.abs(Math.hypot(...first[1].vector) - 1) < 1e-9, "centroid is unit length");
  assert.equal((await embedVisualQuery("cat")).length, 2);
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
  assert.equal((await embedVisualQuery("hand drawn")).length, 2);
  assert.equal(calls, 7);
  delete process.env.VOYAGE_API_KEY;
  assert.deepEqual(await embedVisualQuery("dark mode UI"), []);
});

test("per-query calibration is relative, loose for clear leaders and damped for noise", () => {
  const pack = Array.from({ length: 30 }, (_, i) => 0.1 + (i % 5) * 0.005);
  const clear = calibrateVisual([0.26, 0.22, ...pack]);
  assert.equal(clear[0], 1);
  assert.ok(clear[1] > 0.6, "a close runner-up stays a strong match");
  assert.equal(Math.min(...clear), 0, "candidates at or below the pack average score nothing");
  // 120 unrelated, roughly normal similarities: the best of them is not a confident match.
  let seed = 7;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const noise = Array.from({ length: 120 }, () => 0.15 + 0.02 * (rand() + rand() + rand() - 1.5) * 2);
  assert.ok(Math.max(...calibrateVisual(noise)) < 0.55, "noise never reaches the confident tier");
  assert.deepEqual(calibrateVisual([0.05, 0.04, 0.03, 0.02, 0.01]), [0, 0, 0, 0, 0]);
  assert.deepEqual(calibrateVisual([0.3]), [0.6], "tiny result sets keep plain scaled similarity");
  assert.deepEqual(calibrateVisual([0.5], 1), [0.5], "caption channel scales small sets lower");
  assert.deepEqual(calibrateVisual([]), []);
});

test("facets do not over-match ordinary words", () => {
  const joined = (q: string) => visualQueryVariants(q).join(" | ");
  assert.ok(!joined("mobile app home screen").includes("furnishings"));
  assert.ok(!joined("dark mode app").includes("cinematic"));
  assert.ok(!joined("3d model").includes("fashion"));
  assert.ok(!joined("cool landing page").includes("teal"));
  assert.ok(joined("cool tones").includes("teal"));
});
