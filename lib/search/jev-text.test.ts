import assert from "node:assert/strict";
import { test } from "node:test";
import { search } from "./index";

test("Jev reads document text only for the saves it scores", async (t) => {
  const env = { SUPABASE_URL: "https://jevtext.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "k", TYPESAFE_API_KEY: "k", VOYAGE_API_KEY: "", EMBEDDING_API_KEY: "" };
  const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  const realFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = realFetch;
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const textReads: string[] = [];
  let sent = "";
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.host === "api.typesafe.ai") {
      sent = JSON.parse(String(init?.body)).state.content;
      return Response.json({ answers: { relevant: { noul: 0.9 } } });
    }
    const table = url.pathname.split("/").pop();
    const select = url.searchParams.get("select") ?? "";
    if (table === "save" && select.includes("extracted_text")) {
      textReads.push(url.searchParams.get("limit")!);
      return Response.json([{ id: "s1", extracted_text: "x".repeat(3000) }]);
    }
    if (table === "segment") return Response.json([{ id: "g1", save_id: "s1", modality: "text", loc_kind: "chunk", loc_start: 0, loc_end: null, text: "chunk" }]);
    if (table === "save") return Response.json([{ id: "s1", title: "Title", description: null, preview_url: null, tags: [], kind: "note", status: "ready", created_at: "2026-01-01T00:00:00Z" }]);
    return Response.json([]);
  };

  await search("owner", "warm interior");
  assert.deepEqual(textReads, ["24"]);
  assert.equal(sent, `Title\n${"x".repeat(2500)}`);
});
