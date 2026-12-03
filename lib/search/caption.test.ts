import assert from "node:assert/strict";
import test from "node:test";
import { captionImage, captionText, isCaptionEnabled } from "./caption";
import { embedVisualDocumentText } from "./embed";

test("model replies become one searchable passage, and junk is rejected", () => {
  const text = captionText('Here you go: {"caption":"A calm room with oak furniture.","style":["Japandi","warm neutrals"],"subjects":["sofa","paper lantern"],"kind":"photo"}');
  assert.equal(text, "A calm room with oak furniture. Style: Japandi, warm neutrals. Shows: sofa, paper lantern. Type: photo.");
  assert.equal(captionText("no json here"), null);
  assert.equal(captionText('{"caption":"  "}'), null);
  assert.equal(captionText('{"caption": 5}'), null);
  assert.equal(captionText('{"caption":"ok","style":"nope","subjects":[1,"x"]}'), "ok Shows: x.");
});

test("captioning is dormant without a key and fails soft on provider errors", async (t) => {
  const prev = { a: process.env.ANTHROPIC_API_KEY, v: process.env.VOYAGE_API_KEY, g: process.env.GEMINI_API_KEY };
  t.after(() => {
    for (const [k, v] of [["ANTHROPIC_API_KEY", prev.a], ["VOYAGE_API_KEY", prev.v], ["GEMINI_API_KEY", prev.g]] as const) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  });
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.GEMINI_API_KEY;
  process.env.VOYAGE_API_KEY = "fixture";
  assert.equal(isCaptionEnabled(), false);
  assert.equal(await captionImage(new Uint8Array([1]), "image/png"), null);

  process.env.ANTHROPIC_API_KEY = "fixture";
  assert.equal(isCaptionEnabled(), true);
  let mode: "ok" | "error" | "junk" = "ok";
  const seen: { url: string; body: any }[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const req = new Request(input, init);
    const body = await req.json();
    seen.push({ url: req.url, body });
    if (req.url.includes("voyageai")) {
      return Response.json({ data: [{ index: 0, embedding: Array<number>(1024).fill(0.5) }] });
    }
    if (req.url.includes("generativelanguage")) {
      assert.equal(req.headers.get("x-goog-api-key"), "gemini-fixture");
      assert.ok(req.url.includes("/models/gemini-3.5-flash-lite:generateContent"));
      return Response.json({ candidates: [{ content: { parts: [{ text: '{"caption":"A warm Japandi living room.","style":["Japandi"]}' }] } }] });
    }
    assert.equal(req.headers.get("x-api-key"), "fixture");
    if (mode === "error") return new Response(null, { status: 500 });
    if (mode === "junk") return Response.json({ content: [{ type: "text", text: "sorry" }] });
    return Response.json({ content: [{ type: "text", text: '{"caption":"A charcoal dashboard.","style":["dark mode"]}' }] });
  });
  assert.equal(await captionImage(new Uint8Array([1, 2]), "image/png"), "A charcoal dashboard. Style: dark mode.");
  assert.equal(seen[0].body.messages[0].content[0].source.media_type, "image/png");
  mode = "error";
  assert.equal(await captionImage(new Uint8Array([1]), "image/png"), null);
  mode = "junk";
  assert.equal(await captionImage(new Uint8Array([1]), "image/png"), null);

  process.env.GEMINI_API_KEY = "gemini-fixture";
  assert.equal(await captionImage(new Uint8Array([1]), "image/jpeg"), "A warm Japandi living room. Style: Japandi.");
  const geminiCall = seen.at(-1)!.body;
  assert.equal(geminiCall.contents[0].parts[0].inline_data.mime_type, "image/jpeg");
  assert.equal(geminiCall.generationConfig.responseMimeType, "application/json");
  delete process.env.GEMINI_API_KEY;

  const vector = await embedVisualDocumentText("A charcoal dashboard.");
  assert.equal(vector?.length, 1024);
  assert.equal(seen.at(-1)!.body.input_type, "document");
  assert.equal(await embedVisualDocumentText("   "), null);
});
