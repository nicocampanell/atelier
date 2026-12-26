// Small, dependency-free HTML metadata and text extraction.
export const MAX_TEXT_CHARS = 200_000;

const NAMED: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", mdash: "—", ndash: "–",
  hellip: "…", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", copy: "©",
  middot: "·", bull: "•", laquo: "«", raquo: "»",
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return " ";
      try {
        return String.fromCodePoint(code);
      } catch {
        return " ";
      }
    }
    return NAMED[e.toLowerCase()] ?? m;
  });
}

const collapse = (s: string) => decodeEntities(s).replace(/\s+/g, " ").trim();

export function decodeBody(body: Buffer, contentType: string): string {
  let charset = /charset=["']?([\w-]+)/i.exec(contentType)?.[1];
  if (!charset) {
    charset = /<meta[^>]+charset=["']?([\w-]+)/i.exec(body.subarray(0, 4096).toString("latin1"))?.[1];
  }
  try {
    return new TextDecoder(charset ?? "utf-8").decode(body);
  } catch {
    return new TextDecoder("utf-8").decode(body);
  }
}

export interface HtmlInfo {
  title: string | null;
  description: string | null;
  image: string | null;
  text: string;
}

// Pages are untrusted, so every pattern here must stay linear on unterminated markup. No match
// can end past the last closing token, so only the input up to it is searched. Without this, each
// later opening token is rescanned to the end of the page.
function upTo(s: string, close: string, fn: (head: string) => string): string {
  const last = s.lastIndexOf(close);
  if (last < 0) return s;
  const cut = last + close.length;
  return fn(s.slice(0, cut)) + s.slice(cut);
}

// Drops <name ...>...</name>. A name with no closing tag left is not searched for again.
function stripElements(s: string): string {
  const open = /<(script|style|noscript|template|svg|head|iframe)\b/gi;
  const unclosed = new Set<string>();
  let out = "";
  let copied = 0;
  for (let m = open.exec(s); m; m = open.exec(s)) {
    const name = m[1].toLowerCase();
    if (unclosed.has(name)) continue;
    const close = new RegExp(`</${name}\\s*>`, "gi");
    close.lastIndex = open.lastIndex;
    if (!close.test(s)) {
      unclosed.add(name);
      continue;
    }
    out += s.slice(copied, m.index) + " ";
    copied = open.lastIndex = close.lastIndex;
  }
  return out + s.slice(copied);
}

function titleOf(html: string): string | undefined {
  const open = /<title[^>]*(>?)/i.exec(html);
  if (!open?.[1]) return undefined;
  const start = open.index + open[0].length;
  const close = /<\/title\s*>/gi;
  close.lastIndex = start;
  const end = close.exec(html);
  return end ? html.slice(start, end.index) : undefined;
}

function metaMap(html: string): Map<string, string> {
  const map = new Map<string, string>();
  const tags = html.slice(0, html.lastIndexOf(">") + 1).match(/<meta\b[^>]*>/gi) ?? [];
  for (const tag of tags) {
    const attrs: Record<string, string> = {};
    for (const m of tag.matchAll(/(?<![a-zA-Z_:-])([a-zA-Z_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) {
      attrs[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? "";
    }
    const key = (attrs.property ?? attrs.name ?? "").toLowerCase();
    if (key && attrs.content !== undefined && !map.has(key)) map.set(key, collapse(attrs.content));
  }
  return map;
}

export function extractHtml(html: string, baseUrl: string): HtmlInfo {
  const meta = metaMap(html);
  const titleTag = titleOf(html);
  const title = (titleTag ? collapse(titleTag) : "") || meta.get("og:title") || null;
  const description = meta.get("og:description") || meta.get("description") || null;

  let image: string | null = null;
  const rawImage = meta.get("og:image") || meta.get("twitter:image");
  if (rawImage) {
    try {
      const u = new URL(rawImage, baseUrl);
      if (u.protocol === "http:" || u.protocol === "https:") image = u.toString();
    } catch {
      image = null;
    }
  }

  let h = upTo(html, "-->", (head) => head.replace(/<!--[\s\S]*?-->/g, " "));
  h = stripElements(h);
  h = upTo(h, ">", (head) =>
    head
      .replace(/<\/?(p|div|br|li|tr|h[1-6]|section|article|header|footer|ul|ol|table|blockquote|pre)\b[^>]*>/gi, "\n")
      .replace(/<[^>]*>/g, " "),
  );
  h = decodeEntities(h)
    .replace(/[ \t\f\v\r ]+/g, " ")
    .replace(/ ?\n[ \n]*/g, "\n")
    .trim();
  return {
    title: title ? title.slice(0, 300) : null,
    description: description ? description.slice(0, 1000) : null,
    image,
    text: h.slice(0, MAX_TEXT_CHARS),
  };
}
