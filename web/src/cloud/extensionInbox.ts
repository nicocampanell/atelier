// Brings browser-extension saves from the hosted library into this Mac's library. Read-only on the
// server: the signed-in Supabase client, under row-level security. No Worker API, which the desktop
// app cannot reach.
//
// A save becomes the reference `u-ext-<save id>`. It is added once: the reference itself, or after
// removal the synced "seen on main" list, stops a second import. The canvas places new references and
// the library sync uploads them, so neither happens here.
//
// Stores compute account-scoped keys when first loaded, so they are imported only after openLibrary.
import type { SupabaseClient } from '@supabase/supabase-js';
import { supabase } from '../auth/supabase';
import { blockSize, processImage } from '../refs/image';
import type { Reference } from '../types';
import { accountKey } from './account';

export const INBOX_POLL_MS = 20_000;
/** A page save waits this long for the server to title it before being imported as it is. */
const PROCESSING_WAIT_MS = 10 * 60_000;
const MAX_BYTES = 25 * 1024 * 1024;
const PAGE = 500;
/** Every save row is read on launch and this often after; in between, only what could be new. */
export const FULL_PASS_MS = 60 * 60_000;
/** Re-read behind the newest row seen: a row's `created_at` is stamped a little before it appears. */
const OVERLAP_MS = 5 * 60_000;

const refId = (saveId: string) => `u-ext-${saveId}`;

interface SaveRow {
  id: string;
  kind: string;
  source_url: string | null;
  title: string;
  description: string | null;
  note: string | null;
  status: string;
  tags: string[] | null;
  created_at: string;
}

interface AssetRow {
  save_id: string;
  media_type: string;
  bytes: number;
  storage_path: string;
}

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return 'Saved';
  }
};

/** Live saves: all of them, those created from `since` on, or those with the given ids. */
async function listSaves(client: SupabaseClient, uid: string, filter: { since?: string; ids?: string[] } = {}): Promise<SaveRow[]> {
  const rows: SaveRow[] = [];
  for (let from = 0; ; from += PAGE) {
    let query = client.from('save')
      .select('id,kind,source_url,title,description,note,status,tags,created_at')
      .eq('user_id', uid).is('deleted_at', null);
    if (filter.since) query = query.gte('created_at', filter.since);
    if (filter.ids) query = query.in('id', filter.ids);
    const { data, error } = await query.order('created_at').order('id').range(from, from + PAGE - 1);
    if (error) throw error;
    rows.push(...(data as SaveRow[]));
    if (data.length < PAGE) return rows;
  }
}

async function countSaves(client: SupabaseClient, uid: string): Promise<number | null> {
  const { count, error } = await client.from('save').select('id', { count: 'exact', head: true })
    .eq('user_id', uid).is('deleted_at', null);
  if (error) throw error;
  return count;
}

/**
 * What the last completed pass covered: the newest `created_at` it saw (the server's clock, not
 * this Mac's), how many live saves there were, which of them the next narrow read will return again,
 * and those it could not import yet. Kept in memory, so a relaunch reads everything.
 */
let mark: { uid: string; newest: number; total: number; recent: Set<string>; fullAt: number; waiting: string[] } | null = null;

/**
 * The rows to look at, oldest first so the newest save ends up at the top of the library. `last` is
 * null when everything was read.
 */
async function changedSaves(client: SupabaseClient, uid: string, last: typeof mark) {
  const all = async () => {
    const rows = await listSaves(client, uid);
    return { rows, last: null, total: rows.length };
  };
  if (!last) return all();
  const total = await countSaves(client, uid);
  const rows = await listSaves(client, uid, { since: new Date(last.newest - OVERLAP_MS).toISOString() });
  // A count the new rows don't explain means something changed further back: a row that appeared with
  // an old `created_at`, a restored one, or a deletion.
  if (total !== last.total + rows.filter((row) => !last.recent.has(row.id)).length) return all();
  const found = new Set(rows.map((row) => row.id));
  const ids = last.waiting.filter((id) => !found.has(id));
  const older: SaveRow[] = [];
  for (let from = 0; from < ids.length; from += 100) older.push(...await listSaves(client, uid, { ids: ids.slice(from, from + 100) }));
  return { rows: [...older, ...rows].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at)), last, total };
}

/** Importing onto a stale copy would make the library sync report a conflict between devices. */
async function libraryIsCurrent(client: SupabaseClient, uid: string): Promise<boolean> {
  const { data, error } = await client.from('desktop_library').select('revision').eq('user_id', uid).maybeSingle();
  if (error) throw error;
  return (data?.revision ?? null) === localStorage.getItem(accountKey('atelier.revision'));
}

async function importSave(client: SupabaseClient, save: SaveRow, asset: AssetRow | undefined, stopped: () => boolean): Promise<void> {
  const { refsInternal, LINK_SIZE } = await import('../refs/store');
  const { blobStore } = await import('../refs/idb');
  const id = refId(save.id);
  const url = save.source_url ?? undefined;
  const base: Pick<Reference, 'id' | 'tags' | 'url' | 'source' | 'status' | 'sync' | 'userAdded'> = {
    id, tags: [...new Set(['added', ...(save.tags ?? [])])], url,
    source: url ? hostOf(url) : 'Selection', status: 'ready', sync: 'local', userAdded: true,
  };
  const added = async (ref: Reference, original?: Blob, thumb?: Blob) => {
    if (stopped() || refsInternal.getAny(id)) return;
    if (!await refsInternal.addCapture(ref, original, thumb)) throw new Error('Could not store an extension save');
  };

  if (!asset) {
    if (save.kind === 'note') {
      if (!save.note) return;
      return added({ ...base, kind: 'note', title: save.title || 'Selected text', body: save.note, color: '#fffdf6', w: 240, h: 160 });
    }
    return added({
      ...base, kind: 'link', title: save.title || base.source, body: save.description ?? undefined,
      thought: save.note ?? undefined, color: '#e9e6e0', w: LINK_SIZE.w, h: LINK_SIZE.h,
    });
  }

  const { data, error } = await client.storage.from('atelier-assets').download(asset.storage_path);
  if (error || !data) throw error ?? new Error('Missing extension media');
  // The stored bytes, untouched; only the type is taken from the asset row.
  const original = new Blob([data], { type: asset.media_type });
  const media = { ...base, title: save.title || 'Untitled', thought: save.note ?? undefined };

  if (asset.media_type.startsWith('video/')) {
    if (stopped()) return;
    if (!await blobStore.put(id, 'orig', original)) throw new Error('Could not store an extension save');
    const src = URL.createObjectURL(original);
    refsInternal.setHasBlob(id, true);
    if (!refsInternal.add({ ...media, kind: 'video', src, color: '#e9e6e0', w: 240, h: 180 })) URL.revokeObjectURL(src);
    return;
  }

  // An image this browser cannot decode is still kept, as its own thumbnail.
  const processed = await processImage(original).catch(() => null);
  const thumb = processed?.thumb ?? original;
  const thumbSrc = URL.createObjectURL(thumb);
  await added({
    ...media, kind: 'image', thumbSrc, color: processed?.color ?? '#e9e6e0',
    ...(processed ? blockSize(processed.width, processed.height) : { w: 240, h: 180 }),
  }, original, thumb);
}

async function run(client: SupabaseClient, stopped: () => boolean): Promise<void> {
  const { data: { session } } = await client.auth.getSession();
  const uid = session?.user.id;
  // The open stores belong to one account. Until the canvas has recorded what it already holds,
  // a new reference would be taken for an old one and never placed.
  if (!uid || !accountKey('').endsWith(uid) || localStorage.getItem(accountKey('atelier.main.seen.v1')) === null) return;

  const { refsInternal, refsReady } = await import('../refs/store');
  await refsReady;
  const seen = new Set<string>(JSON.parse(localStorage.getItem(accountKey('atelier.main.seen.v1')) ?? '[]'));
  const have = new Set(refsInternal.allUsers().map((ref) => ref.serverId));
  const started = Date.now();
  // abs: a clock set backwards must not postpone the full pass.
  const due = !mark || mark.uid !== uid || Math.abs(started - mark.fullAt) >= FULL_PASS_MS;
  const { rows, last, total } = await changedSaves(client, uid, due ? null : mark);
  const waiting: string[] = [];
  const fresh = rows.filter((save) => {
    const id = refId(save.id);
    if (refsInternal.getAny(id) || seen.has(id) || have.has(save.id)) return false;
    const ready = save.kind !== 'url' || save.status === 'ready' || save.status === 'failed'
      || started - Date.parse(save.created_at) > PROCESSING_WAIT_MS;
    if (!ready) waiting.push(save.id);
    return ready;
  });
  // Only a pass that dealt with every row may narrow the next one.
  const done = () => {
    const newest = rows.reduce((max, row) => Math.max(max, Date.parse(row.created_at)), last?.newest ?? 0);
    const recent = new Set(rows.filter((row) => Date.parse(row.created_at) >= newest - OVERLAP_MS).map((row) => row.id));
    mark = { uid, newest, total, recent, fullAt: last?.fullAt ?? started, waiting };
  };
  if (!fresh.length) return done();
  if (!await libraryIsCurrent(client, uid)) return;

  let failure: unknown;
  for (let from = 0; from < fresh.length; from += 100) {
    const batch = fresh.slice(from, from + 100);
    const { data, error } = await client.from('asset')
      .select('save_id,media_type,bytes,storage_path')
      .eq('user_id', uid).in('save_id', batch.map((save) => save.id));
    if (error) throw error;
    const assets = new Map((data as AssetRow[]).map((asset) => [asset.save_id, asset]));
    for (const save of batch) {
      if (stopped()) return;
      const asset = assets.get(save.id);
      const media = save.kind === 'image' || save.kind === 'video';
      // The asset row is written just after its save row.
      if (media && !asset) waiting.push(save.id);
      // Files (PDF, text) have no reference type here, and the extension does not create them.
      if (save.kind === 'file' || (media && (!asset || asset.bytes > MAX_BYTES || !asset.storage_path.startsWith(`${uid}/`)))) continue;
      try {
        await importSave(client, save, media ? asset : undefined, stopped);
      } catch (error) {
        failure ??= error;
        waiting.push(save.id);
      }
    }
  }
  // A stop during the last import leaves that save unimported.
  if (stopped()) return;
  done();
  if (failure) throw failure;
}

let running: Promise<void> | null = null;

/** One import pass. Overlapping calls share it. Rejects when something is left to retry. */
export function syncExtensionInbox(client: SupabaseClient, stopped: () => boolean = () => false): Promise<void> {
  running ??= run(client, stopped).finally(() => { running = null; });
  return running;
}

/** Call after openLibrary. Imports now, then periodically and on focus or reconnect. Returns stop(). */
export function startExtensionInbox(): () => void {
  const client = supabase;
  if (!client) return () => {};
  // A new start, perhaps for another session, reads everything.
  mark = null;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const poll = async () => {
    clearTimeout(timer);
    // Offline or a failed download: the next pass retries.
    await syncExtensionInbox(client, () => stopped).catch((error) => console.warn('Extension inbox will retry', error));
    if (stopped) return;
    clearTimeout(timer);
    // Right after launch the canvas may not have mounted yet, so look again soon.
    timer = setTimeout(poll, localStorage.getItem(accountKey('atelier.main.seen.v1')) === null ? 1000 : INBOX_POLL_MS);
  };
  const wake = () => void poll();
  window.addEventListener('focus', wake);
  window.addEventListener('online', wake);
  wake();
  return () => {
    stopped = true;
    clearTimeout(timer);
    window.removeEventListener('focus', wake);
    window.removeEventListener('online', wake);
  };
}
