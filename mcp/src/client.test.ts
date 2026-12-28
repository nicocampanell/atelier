import assert from "node:assert/strict";
import { test } from "node:test";
import { AtelierClient, type Save } from "./client.js";

const config = { apiUrl: "https://api.example", supabaseUrl: "https://storage.example", supabaseAnonKey: "key", email: "test@example.org", password: "test" };
const save = (id: string, sourceUrl: string): Save => ({ id, sourceUrl, kind: "url", title: id, description: null, previewUrl: null, asset: null, status: "ready", error: null, duplicateOf: null, tags: [], createdAt: "2026-01-01" });

test("exact source URL resolution reads subsequent pages and rejects duplicate or missing references", async () => {
  const client = new AtelierClient(config);
  const target = "https://site.example/reference";
  let duplicate = false;
  client.api = async <T>(path: string): Promise<T> => {
    if (path === "/api/saves/s2") return save("s2", target) as T;
    if (path.includes("cursor=next")) return { saves: [save("s2", target)], next: null } as T;
    return { saves: [save("s1", duplicate ? target : `${target}-other`)], next: "next" } as T;
  };
  assert.equal((await client.getSaveBySourceUrl(target)).id, "s2");
  await assert.rejects(client.getSaveBySourceUrl("https://site.example/missing"), /No saved reference/);
  duplicate = true;
  await assert.rejects(client.getSaveBySourceUrl(target), /Multiple saved references/);
});

test("exact source URL lookup stops if pagination repeats", async () => {
  const client = new AtelierClient(config);
  client.api = async <T>(): Promise<T> => ({ saves: [], next: "same" }) as T;
  await assert.rejects(client.getSaveBySourceUrl("https://site.example"), /repeated pagination cursor/);
});

test("uses the owner's exact-source lookup when the API confirms support", async () => {
  const client = new AtelierClient(config);
  const target = "https://site.example/a?x=1";
  const calls: string[] = [];
  client.api = async <T>(path: string): Promise<T> => {
    calls.push(path);
    if (path === "/api/saves/s1") return save("s1", target) as T;
    return { saves: [save("s1", target)], next: null, exactSource: true } as T;
  };
  assert.equal((await client.getSaveBySourceUrl(target)).id, "s1");
  assert.equal(new URL(calls[0]!, "https://api.example").searchParams.get("sourceUrl"), target);
  assert.equal(calls.length, 2);
});

test("save reads run at most six at a time, skip missing saves and share one sign-in", async () => {
  const client = new AtelierClient(config);
  let signIns = 0;
  const inner = client as unknown as { supabase: { auth: { signInWithPassword: () => Promise<unknown> } } };
  inner.supabase.auth.signInWithPassword = async () => {
    signIns++;
    return { data: { session: { access_token: "t", expires_at: Date.now() / 1000 + 3600 } }, error: null };
  };
  let active = 0;
  let peak = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    // An older deployment answers the batch request with a plain first page.
    if (String(input).includes("?ids=")) return Response.json({ ok: true, data: { saves: [], next: null } });
    peak = Math.max(peak, ++active);
    await new Promise((r) => setTimeout(r, 5));
    active--;
    const id = String(input).split("/").pop()!;
    return Response.json(id === "s3" ? { ok: false, error: { code: "not_found", message: "gone" } } : { ok: true, data: save(id, "https://site.example") });
  };
  try {
    const ids = Array.from({ length: 20 }, (_, i) => `s${i}`);
    const saves = await client.getSaves(ids);
    assert.deepEqual([...saves.keys()].sort(), ids.filter((id) => id !== "s3").sort());
    assert.equal(peak, 6);
    assert.equal(signIns, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("saves are read 100 per request when the API supports ids", async () => {
  const client = new AtelierClient(config);
  const paths: string[] = [];
  client.api = async <T>(path: string): Promise<T> => {
    paths.push(path);
    return { saves: path.split("=")[1]!.split(",").map((id) => save(id, "https://site.example")), byIds: true } as T;
  };
  const ids = Array.from({ length: 250 }, (_, i) => `s${i}`);
  assert.equal((await client.getSaves(ids)).size, 250);
  assert.equal(paths.length, 3);
});
