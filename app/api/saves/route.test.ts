import assert from "node:assert/strict";
import { mock, test } from "node:test";
import * as assets from "../../../lib/assets";

let uploads = 0;
mock.module(new URL("../../../lib/auth.ts", import.meta.url), {
  exports: { requireUser: async () => "owner-id" },
});
mock.module(new URL("../../../lib/assets.ts", import.meta.url), {
  exports: {
    ...assets,
    storeAssetBytes: async () => { uploads++; return "owner-id/asset"; },
  },
});

const { POST } = await import("./route");

test("expectedKind video rejects an image before storage", async () => {
  const form = new FormData();
  form.set("file", new File([Buffer.from("89504e470d0a1a0a", "hex")], "image.png"));
  form.set("expectedKind", "video");
  const response = await POST(new Request("http://localhost/api/saves", { method: "POST", body: form }));
  assert.equal(response.status, 415);
  assert.equal(uploads, 0);
});
