import assert from "node:assert/strict";
import { test } from "node:test";
import { sniffUpload } from "./assets";

test("recognizes MP4 and WebM video containers", () => {
  const mp4 = Buffer.from("000000186674797069736f6d0000020069736f6d6d703432", "hex");
  const webm = Buffer.from("1a45dfa3974286810142f7810142f2810442f381084282847765626d", "hex");
  assert.equal(sniffUpload(mp4)?.mediaType, "video/mp4");
  assert.equal(sniffUpload(mp4)?.kind, "video");
  assert.equal(sniffUpload(webm)?.mediaType, "video/webm");
  assert.equal(sniffUpload(webm)?.kind, "video");
});

test("rejects truncated containers and other media container types", () => {
  assert.equal(sniffUpload(Buffer.from("000000186674797069736f6d", "hex")), null);
  assert.equal(sniffUpload(Buffer.from("00000014667479704d3441200000000069736f6d", "hex")), null);
  assert.equal(sniffUpload(Buffer.from("1a45dfa39f4282886d6174726f736b61", "hex")), null);
});
