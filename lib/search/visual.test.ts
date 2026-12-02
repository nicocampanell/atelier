import assert from "node:assert/strict";
import test from "node:test";
import { GET } from "../../app/api/search/route";
import { indexVisualSave } from "./visual";
import { getServiceClient } from "../supabase";
import type { ApiResult, SearchResponse } from "../types";

const owner = "11111111-1111-4111-8111-111111111111";
const vector = [1, ...Array<number>(1023).fill(0)];
const oldImage = {
  id: "old-image", title: "IMG_1051", kind: "image", status: "ready",
  created_at: "2020-01-01T00:00:00Z",
};
const newPoster = {
  id: "colorful-poster", title: "Colorful poster", kind: "image", status: "ready",
  created_at: "2026-12-01T00:00:00Z",
};
const webp = "RIFF----WEBP";

test("visual search indexes pixels and blends whole-query matches with keyword fallback", async (t) => {
  const env = {
    SUPABASE_URL: "https://test.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "test-service-role",
    ATELIER_OWNER_EMAIL: "owner@example.com",
    ATELIER_OWNER_USER_ID: owner,
    VOYAGE_API_KEY: "test-voyage",
    EMBEDDING_API_KEY: "",
    TYPESAFE_API_KEY: "",
  };
  const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  const globals = globalThis as typeof globalThis & { __atelierJobsKicked?: boolean };
  const kicked = globals.__atelierJobsKicked;
  globals.__atelierJobsKicked = true;
  t.after(() => {
    globals.__atelierJobsKicked = kicked;
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  let provider: "ok" | "offline" | "bad-vector" = "ok";
  let rpcAvailable = true;
  let embeddingWrites = 0;
  let visualLookups = 0;
  let queryEmbeddings = 0;
  let lastText: string | undefined;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    if (url.hostname === "api.voyageai.com") {
      assert.equal(url.pathname, "/v1/multimodalembeddings");
      const body = await req.json() as {
        model: string;
        input_type: string;
        inputs: { content: { type: string; image_base64?: string; text?: string }[] }[];
      };
      assert.equal(body.model, "voyage-multimodal-3.5");
      const content = body.inputs[0].content[0];
      if (body.input_type === "document") {
        assert.equal(content.type, "image_base64");
        assert.equal(content.image_base64, `data:image/webp;base64,${Buffer.from(webp).toString("base64")}`);
      } else {
        queryEmbeddings++;
        assert.equal(body.input_type, "query");
        assert.equal(content.type, "text");
        lastText = content.text;
      }
      if (provider === "offline") return new Response(null, { status: 503 });
      return Response.json({ data: [{ embedding: provider === "ok" ? vector : [1] }] });
    }

    assert.equal(url.hostname, "test.supabase.co");
    if (url.pathname === "/auth/v1/user") return Response.json({ id: owner, email: env.ATELIER_OWNER_EMAIL });
    if (url.pathname.startsWith("/storage/v1/object/")) return new Response(webp);
    if (url.pathname.endsWith("/search_segments")) {
      const body = await req.json() as { uid: string };
      assert.equal(body.uid, owner);
      return Response.json([{
        id: "keyword", save_id: newPoster.id, title: newPoster.title, text: newPoster.title,
        modality: "text", loc_kind: "chunk", loc_start: 0, loc_end: null, rank: 1,
      }]);
    }
    if (url.pathname.endsWith("/search_visual_saves")) {
      visualLookups++;
      const body = await req.json();
      assert.deepEqual(body, { uid: owner, query_embedding: JSON.stringify(vector), kinds: ["image"] });
      if (!rpcAvailable) return Response.json({ message: "RPC unavailable" }, { status: 503 });
      return Response.json([{ save_id: oldImage.id, title: oldImage.title, tags: [], similarity: 0.55 }]);
    }

    assert.equal(url.searchParams.get("user_id"), `eq.${owner}`);
    if (url.pathname.endsWith("/asset")) {
      return Response.json(url.searchParams.get("save_id") === `eq.${oldImage.id}`
        ? [{ storage_path: `${owner}/old-image`, bytes: webp.length, media_type: "image/webp" }]
        : []);
    }
    if (url.pathname.endsWith("/save") && req.method === "PATCH") {
      embeddingWrites++;
      assert.equal(url.searchParams.get("id"), `eq.${oldImage.id}`);
      assert.equal(url.searchParams.get("deleted_at"), "is.null");
      assert.equal(url.searchParams.get("visual_embedding_v1"), "is.null");
      assert.deepEqual(await req.json(), { visual_embedding_v1: JSON.stringify(vector) });
      return Response.json([{ id: oldImage.id }]);
    }
    assert.equal(url.pathname, "/rest/v1/save");
    assert.equal(url.searchParams.get("deleted_at"), "is.null");
    return Response.json(url.searchParams.get("id")?.includes(oldImage.id) ? [oldImage, newPoster] : [newPoster]);
  });

  const client = getServiceClient();
  assert.equal(await indexVisualSave(client, owner, oldImage.id, null), "indexed");
  provider = "bad-vector";
  assert.equal(await indexVisualSave(client, owner, oldImage.id, null), "failed");
  assert.equal(embeddingWrites, 1);
  provider = "ok";

  async function search(q: string) {
    const response = await GET(new Request(`https://atelier.test/api/search?kinds=image&q=${encodeURIComponent(q)}`, {
      headers: { Authorization: "Bearer test-jwt" },
    }));
    assert.equal(response.status, 200);
    const result = await response.json() as ApiResult<SearchResponse>;
    assert.ok(result.ok);
    return result.data;
  }

  const unauthorized = await GET(new Request("https://atelier.test/api/search?q=poster"));
  assert.equal(unauthorized.status, 401);
  for (const q of ["poster", "warm", "typography", "monochrome poster", "clean UI"]) {
    const result = await search(q);
    assert.equal(lastText, q);
    assert.equal(result.semantic, true);
    assert.ok(result.hits.some((hit) => hit.save.id === oldImage.id));
    if (q === "monochrome poster") {
      assert.equal(result.hits[0].save.id, oldImage.id);
      assert.equal(result.hits[0].matchedBy, "meaning");
    }
  }

  for (const q of ["c", "ca", "IMG_1051"]) {
    assert.equal((await search(q)).semantic, false);
  }
  assert.equal(queryEmbeddings, 5);
  assert.equal(visualLookups, 5);
  rpcAvailable = false;
  assert.equal((await search("poster")).hits[0].save.id, newPoster.id);
  assert.equal(queryEmbeddings, 5);
  rpcAvailable = true;
  provider = "offline";
  assert.equal((await search("poster")).semantic, true);
  assert.equal(queryEmbeddings, 5);
  const fallback = await search("type poster");
  assert.equal(fallback.semantic, false);
  assert.equal(fallback.hits[0].save.id, newPoster.id);
  assert.equal(visualLookups, 7);
  provider = "ok";
  assert.equal((await search("type poster")).semantic, true);
  assert.equal(queryEmbeddings, 7);
});
