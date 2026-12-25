/** The desktop app's library: one JSON snapshot per account in `desktop_library`. */

type Row = { id: string; kind: string; title?: string; body?: string; thought?: string; url?: string; source?: string; tags?: string[] };
type Layout = { boards?: { id: string; name: string }[]; items?: Record<string, { refId?: string; boardId?: string }[]> };
export type Snapshot = { refs: Row[]; layout: Layout };

export function parseSnapshot(raw: { refs?: unknown; boards?: unknown }): Snapshot {
  return {
    refs: Array.isArray(raw.refs) ? (raw.refs as Row[]) : [],
    layout: typeof raw.boards === "string" ? (JSON.parse(raw.boards) as Layout) : {},
  };
}

// Values the app fills in by itself. Mirrors web/src/search/meaningfulText.ts.
const AUTO_SOURCES = new Set(["Upload", "Note", "Screenshot", "Selection", "Link", "Saved", "Drawing"]);
const AUTO_TITLES = new Set(["Untitled", "Untitled image", "Untitled video", "Untitled note", "Screenshot", "Selected text", "Link", "Note", "Drawing"]);
const MAX_TEXT = 4000;

function compact(ref: Row) {
  const tags = (ref.tags ?? []).filter((tag) => tag !== "added");
  return {
    id: ref.id,
    kind: ref.kind,
    ...(ref.title && !AUTO_TITLES.has(ref.title) ? { title: ref.title } : {}),
    ...(ref.body ? { text: ref.body.slice(0, MAX_TEXT) } : {}),
    ...(ref.thought ? { thought: ref.thought } : {}),
    ...(ref.url ? { url: ref.url } : ref.source && !AUTO_SOURCES.has(ref.source) ? { source: ref.source } : {}),
    ...(tags.length ? { tags } : {}),
  };
}

function line(ref: Row): string {
  const label = [ref.title && !AUTO_TITLES.has(ref.title) ? ref.title : "", ref.body, ref.url].find(Boolean);
  return [ref.id.slice(0, 10), ref.kind, label && JSON.stringify(label.trim().split("\n")[0]!.slice(0, 48))].filter(Boolean).join(" ");
}

/** One pasted id, full or the short `u-xxxxxxxx` form. */
export function lookup({ refs, layout }: Snapshot, id: string) {
  const board = layout.boards?.find((b) => b.id === id);
  if (board) {
    const items = (layout.items?.[id] ?? []).flatMap((item) => {
      if (item.boardId) return [`${item.boardId} board`];
      const ref = refs.find((r) => r.id === item.refId);
      return ref ? [line(ref)] : [];
    });
    return { id, kind: "board", name: board.name, items };
  }
  const exact = refs.find((r) => r.id === id);
  if (exact) return compact(exact);
  const matches = id.startsWith("u-") && id.length >= 8 ? refs.filter((r) => r.id.startsWith(id)) : [];
  if (matches.length === 1) return compact(matches[0]!);
  return { id, error: matches.length ? `matches ${matches.length} references; use a longer id` : "not found in the library" };
}
