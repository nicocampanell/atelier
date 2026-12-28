import assert from "node:assert/strict";
import { test } from "node:test";
import { extractHtml } from "./extract";

const url = "https://example.com/page";

test("reads metadata and text, keeping unterminated markup as text", () => {
  const html = `<head><title>Hi &amp; bye</title ><meta property="og:image" content="/a.png"><meta name=description content='d'></head>
<body><!-- no --><script>no()</SCRIPT ><p>one</p><svg><title>no</title></svg>two <!-- open <em`;
  assert.deepEqual(extractHtml(html, url), {
    title: "Hi & bye",
    description: "d",
    image: "https://example.com/a.png",
    text: "one\ntwo <!-- open <em",
  });
});

test("parses malformed pages in linear time", { timeout: 60_000 }, () => {
  const started = performance.now();
  for (const piece of ["<", "<!--", "<svg ", "<meta ", "<title>", "<p "]) extractHtml(piece.repeat(20_000), url);
  extractHtml(`<meta ${"a".repeat(100_000)}>`, url);
  // Well under a second when linear; minutes when a pattern rescans the page.
  assert.ok(performance.now() - started < 5000);
});
