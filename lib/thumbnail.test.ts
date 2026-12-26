import assert from "node:assert/strict";
import { test } from "node:test";
import { removeAssetObjects, signedUrlForAsset, storeThumbnail } from "./assets";

const png = (w: number, h: number) => {
  const b = Buffer.alloc(24);
  b.write("89504e470d0a1a0a0000000d49484452", "hex");
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
};
const webp = (w: number, h: number) => {
  const b = Buffer.alloc(30);
  b.write("RIFF", 0);
  b.write("WEBPVP8X", 8);
  b.writeUIntLE(w - 1, 24, 3);
  b.writeUIntLE(h - 1, 27, 3);
  return b;
};

test("thumbnails sit beside the original, fall back to it, and are removed with it", async () => {
  process.env.SUPABASE_URL = "https://test.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-key";
  // Keeps db() from re-queuing jobs against the stub.
  (globalThis as { __atelierJobsKicked?: boolean }).__atelierJobsKicked = true;
  const objects = new Set(["u1/a"]);
  let mediaType = "image/png";
  let reads = 0;
  let deletedAfter = Infinity; // asset lookups that still find the row
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const req = new Request(input, init);
    const path = decodeURIComponent(new URL(req.url).pathname);
    if (path === "/rest/v1/asset") return Response.json(reads++ < deletedAfter ? [{ media_type: mediaType, storage_path: "u1/a", save_id: "s", bytes: 1000 }] : []);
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
    const key = path.replace("/storage/v1/object/atelier-assets/", "");
    // What storage-api answers for an existing object without upsert.
    if (objects.has(key)) return Response.json({ statusCode: "409", code: "KeyAlreadyExists", error: "KeyAlreadyExists", message: "x" }, { status: 400 });
    objects.add(key);
    return Response.json({ Key: "ok" });
  };
  try {
    assert.match((await signedUrlForAsset("u1", "a", true))!, /\/u1\/a\?/);
    const thumb = png(640, 427);
    for (const bad of [Buffer.from("<html>"), png(641, 10), webp(10, 641)]) {
      await assert.rejects(storeThumbnail("u1", "a", bad), /thumbnail must be/);
    }
    assert.equal(await storeThumbnail("u1", "a", Buffer.concat([thumb, Buffer.alloc(1000)])), false, "not smaller than the original");
    mediaType = "image/gif";
    assert.equal(await storeThumbnail("u1", "a", thumb), false);
    mediaType = "image/png";
    reads = 0;
    deletedAfter = 1; // the save is deleted while the upload is in flight
    assert.equal(await storeThumbnail("u1", "a", thumb), false);
    assert.deepEqual([...objects], ["u1/a"]);
    deletedAfter = Infinity;
    assert.equal(await storeThumbnail("u1", "a", webp(640, 427)), true);
    assert.equal(await storeThumbnail("u1", "a", thumb), true, "an existing thumbnail is kept, not an error");
    assert.match((await signedUrlForAsset("u1", "a", true))!, /\/u1\/a\.thumb\?/);
    assert.match((await signedUrlForAsset("u1", "a"))!, /\/u1\/a\?/);
    await removeAssetObjects("u1", ["u1/a"]);
    assert.equal(objects.size, 0);
  } finally {
    globalThis.fetch = realFetch;
  }
});
