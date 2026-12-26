import assert from "node:assert/strict";
import { test } from "node:test";
import { removeAssetObjects, signedUrlForAsset, storeThumbnail } from "./assets";

const png = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");

test("thumbnails sit beside the original, fall back to it, and are removed with it", async () => {
  process.env.SUPABASE_URL = "https://test.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-key";
  // Keeps db() from re-queuing jobs against the stub.
  (globalThis as { __atelierJobsKicked?: boolean }).__atelierJobsKicked = true;
  const objects = new Set(["u1/a"]);
  let mediaType = "image/png";
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const req = new Request(input, init);
    const path = decodeURIComponent(new URL(req.url).pathname);
    if (path === "/rest/v1/asset") return Response.json([{ media_type: mediaType, storage_path: "u1/a", save_id: "s" }]);
    if (path === "/rest/v1/save") return Response.json([{ id: "s" }]);
    const signed = /^\/storage\/v1\/object\/sign\/atelier-assets\/(.+)$/.exec(path);
    if (signed) {
      return objects.has(signed[1])
        ? Response.json({ signedURL: `/object/sign/atelier-assets/${signed[1]}?token=t` })
        : Response.json({ message: "Object not found" }, { status: 400 });
    }
    if (req.method === "DELETE") {
      for (const key of ((await req.json()) as { prefixes: string[] }).prefixes) objects.delete(key);
      return Response.json([]);
    }
    objects.add(path.replace("/storage/v1/object/atelier-assets/", ""));
    return Response.json({ Key: "ok" });
  };
  try {
    assert.match((await signedUrlForAsset("u1", "a", true))!, /\/u1\/a\?/);
    await assert.rejects(storeThumbnail("u1", "a", Buffer.from("<html>")), /image/);
    mediaType = "image/gif";
    assert.equal(await storeThumbnail("u1", "a", png), false);
    mediaType = "image/png";
    assert.equal(await storeThumbnail("u1", "a", png), true);
    assert.match((await signedUrlForAsset("u1", "a", true))!, /\/u1\/a\.thumb\?/);
    assert.match((await signedUrlForAsset("u1", "a"))!, /\/u1\/a\?/);
    await removeAssetObjects("u1", ["u1/a"]);
    assert.equal(objects.size, 0);
  } finally {
    globalThis.fetch = realFetch;
  }
});
