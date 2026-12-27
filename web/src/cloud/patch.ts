/**
 * What an edit changed in the library snapshot, so that only that is uploaded.
 * The server side is `patch_desktop_library`, and the order rule here has to match it:
 * new rows first, then the rows already there, in place, without the removed ones.
 */

type Row = { id: string };
type Snapshot = { refs: Row[] } & Record<string, unknown>;
export type Patch = { fields: Record<string, unknown>; upsert: Row[]; remove: string[] };

/** Equality as stored: key order and keys holding `undefined` do not survive the database. */
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const x = a as Record<string, unknown>, y = b as Record<string, unknown>;
  return Object.keys(x).every(k => same(x[k], y[k])) && Object.keys(y).every(k => y[k] === undefined || x[k] !== undefined);
}

/** The patch turning `base` into `next`, or null if a patch cannot say it exactly. */
export function diff(base: Snapshot, next: Snapshot): Patch | null {
  if (Object.keys(base).some(k => next[k] === undefined)) return null;
  const fields = Object.fromEntries(Object.entries(next).filter(([k, v]) => k !== 'refs' && !same(v, base[k])));
  const held = new Map(base.refs.map(r => [r.id, r]));
  const kept = new Set(next.refs.map(r => r.id));
  const upsert = next.refs.filter(r => !same(r, held.get(r.id)));
  const remove = base.refs.filter(r => !kept.has(r.id)).map(r => r.id);
  const order = [...upsert.filter(r => !held.has(r.id)), ...base.refs.filter(r => kept.has(r.id))];
  if (order.length !== next.refs.length || order.some((r, i) => r.id !== next.refs[i].id)) return null;
  return { fields, upsert, remove };
}

/** What the server's merged records must hash to, or it writes nothing. */
export async function idsHash(refs: Row[]): Promise<string> {
  const bytes = new TextEncoder().encode(refs.map(r => r.id).join('\n'));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}
