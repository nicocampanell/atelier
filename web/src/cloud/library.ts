import type { SupabaseClient } from '@supabase/supabase-js';
import { accountKey, beforeHydration, setAccount } from './account';
import { clearMediaDeletes, configureMedia, flushMediaDeletes, hasCloudMedia, markMediaUploaded, trimCloudOriginals, uploadMedia } from '../refs/cloudMedia';
import { blobStore } from '../refs/idb';
import { diff, idsHash } from './patch';

type Row = ReturnType<typeof import('../refs/store').cloudRecords>[number];
/** `missing` lists media whose files are not in Storage, although their metadata is. */
type Snapshot = { version: 1; boards: string | null; seen: string | null; refs: Row[]; missing?: string[] };
const media = (rows: Row[]) => rows.filter(r => r.kind === 'image' || r.kind === 'video').map(r => r.id);
export class Conflict extends Error {}
/** Servers without the patch function: not asked again, so edits are not uploaded twice. */
const wholeOnly = new WeakSet<SupabaseClient>();

/** A held pointer delays the upload this long at most, so a lost release can't leave edits unsent. */
export const MAX_HOLD_MS = 30_000;

/**
 * Whether a drag, resize or stroke is still going on. Cards save their position as they move, and
 * every upload is the whole library, so uploads wait for the pointer to come up.
 */
function trackPointer(): () => boolean {
  let since = 0;
  const release = () => { since = 0; };
  window.addEventListener('pointerdown', () => { since = Date.now(); }, true);
  window.addEventListener('pointerup', release, true);
  window.addEventListener('pointercancel', release, true);
  // A release this window never heard about shows up as a move with no button down.
  window.addEventListener('pointermove', (event) => { if (!(event as PointerEvent).buttons) release(); }, true);
  window.addEventListener('blur', release);
  document.addEventListener('visibilitychange', () => { if (document.hidden) release(); });
  return () => since !== 0 && Math.abs(Date.now() - since) < MAX_HOLD_MS;
}

const inCloud = (s: Snapshot) => {
  // Snapshots written before `missing` existed only ever had the files of ready references uploaded.
  const missing = new Set(s.missing ?? media(s.refs.filter(r => r.status !== 'ready')));
  return media(s.refs).filter(id => !missing.has(id));
};

function missingNotice(rows: Row[]): string {
  const lost = new Set(media(rows).filter(id => !hasCloudMedia(id)));
  if (!lost.size) return '';
  const names = rows.filter(r => lost.has(r.id)).map(r => `“${(r as { title?: string }).title || 'Untitled'}”`);
  const more = names.length > 3 ? ` and ${names.length - 3} more` : '';
  return `Synced, but some files aren’t in the cloud: ${names.slice(0, 3).join(', ')}${more}.`;
}

/** `base` is the snapshot stored at `revision`, when known: then only the difference is uploaded. */
export async function commit(client: SupabaseClient, uid: string, revision: string | null, snapshot: Snapshot, next: string = crypto.randomUUID(), base: Snapshot | null = null) {
  const patch = revision && base && !wholeOnly.has(client) && diff(base, snapshot);
  if (patch) {
    const { data, error } = await client.rpc('patch_desktop_library', { expected: revision, next, ...patch, ids_hash: await idsHash(snapshot.refs) });
    if (!error) {
      if (!data) throw new Conflict();
      return next;
    }
    // A code means the server refused and wrote nothing (no such function yet, or its merge
    // would not match ours): send it all.
    if (!error.code) throw error;
    if (error.code === 'PGRST202') wholeOnly.add(client);
  }
  const table = client.from('desktop_library');
  const row = { revision: next, snapshot };
  const request = revision ? table.update(row).eq('user_id', uid).eq('revision', revision)
    : table.insert({ ...row, user_id: uid });
  const { data, error } = await request.select('revision').maybeSingle();
  if (error && error.code !== '23505') throw error;
  if (!data) throw new Conflict();
  return next;
}

/** How long a launch waits for the cloud when there is a local copy to open instead. */
export const OPEN_TIMEOUT_MS = 15_000;

/** Deep equality of stored records, ignoring key order: the cloud's JSON column reorders keys. */
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  // Only plain objects and arrays: a Blob or a Date has no keys and would otherwise equal {}.
  const tag = Object.prototype.toString.call(a);
  if (tag !== Object.prototype.toString.call(b) || (tag !== '[object Object]' && tag !== '[object Array]')) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length &&
    keys.every(k => Object.hasOwn(b, k) && same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

export async function openLibrary(client: SupabaseClient, uid: string, report: (message: string) => void) {
  setAccount(uid);
  configureMedia(client, uid);
  const boards = accountKey('atelier.boards.v1');
  const seen = accountKey('atelier.main.seen.v1');
  const base = accountKey('atelier.revision');
  const pending = accountKey('atelier.pending');
  /** The revision of a write whose outcome is unknown. Retries reuse it, so a lost reply is recognizable. */
  const attempted = accountKey('atelier.attempted');
  /** The cloud row the user chose over local edits, kept until it has been applied. */
  const chosen = accountKey('atelier.chosen');
  const query = () => client.from('desktop_library').select('revision,snapshot').eq('user_id', uid);
  const read = () => query().maybeSingle();
  // A server that never answers must not keep a cached library shut. Without one there is nothing to
  // open, so wait. A timeout takes the same path as being offline.
  const result = await (localStorage.getItem(base) ? query().abortSignal(AbortSignal.timeout(OPEN_TIMEOUT_MS)).maybeSingle() : read());
  const { error } = result;
  const dirty = !!localStorage.getItem(pending);
  const stored = error && !dirty ? localStorage.getItem(chosen) : null;
  const data = stored ? JSON.parse(stored) as NonNullable<typeof result.data> : result.data;
  if (data && data.revision === localStorage.getItem(attempted)) {
    localStorage.setItem(base, data.revision);
    localStorage.removeItem(attempted);
  }
  let revision = localStorage.getItem(base);
  /** The snapshot the cloud holds at `revision`, when this session knows it. */
  let remote: Snapshot | null = null;
  if (error && !data && !revision && !dirty) throw error;
  const cached = await blobStore.metaAll() as Row[] | null;
  if (!cached) throw new Error('Local storage unavailable');
  const saved: Snapshot | undefined = data?.snapshot;
  beforeHydration(async validate => {
    if (saved) {
      if (!Array.isArray(saved.refs) || saved.refs.some(r => !validate(r)) ||
          new Set(saved.refs.map(r => r.id)).size !== saved.refs.length) throw new Error('Invalid references');
      if (saved.version !== 1 || !Array.isArray(saved.refs)) throw new Error('Invalid library');
      if (saved.boards !== null) {
        const layout = JSON.parse(saved.boards);
        if (layout.version !== 1 || !Array.isArray(layout.boards) || !layout.items ||
            Object.values(layout.items).some(items => !Array.isArray(items))) throw new Error('Invalid board layout');
      }
      markMediaUploaded(inCloud(saved));
      localStorage.setItem(accountKey('atelier.confirmed'), JSON.stringify(inCloud(saved)));
    }
    if (!dirty && data && saved) {
      const ids = new Set(saved.refs.map(r => r.id));
      // Rewriting records that have not changed takes WebKit half a minute at 5000 of them.
      const held = new Map(cached.map(r => [r.id, r]));
      const changed = saved.refs.filter(r => !same(r, held.get(r.id)));
      if (!await blobStore.metaWrite(changed, cached.filter(r => !ids.has(r.id)).map(r => r.id))) throw new Error('Restore failed');
      for (const [key, value] of [[boards, saved.boards], [seen, saved.seen]] as const) {
        if (value === null) localStorage.removeItem(key);
        else localStorage.setItem(key, value);
      }
      revision = data.revision;
      remote = saved;
      localStorage.setItem(base, data.revision);
      localStorage.removeItem(attempted);
      localStorage.removeItem(chosen);
      void trimCloudOriginals(media(saved.refs).reverse());
    }
  });
  if (error) markMediaUploaded(JSON.parse(localStorage.getItem(accountKey('atelier.confirmed')) ?? '[]'));
  const { refsReady, refsStore, cloudRecords } = await import('../refs/store');
  await refsReady;

  const snapshot = (): Snapshot => ({ version: 1, boards: localStorage.getItem(boards), seen: localStorage.getItem(seen), refs: cloudRecords() });
  let previous = dirty ? '' : JSON.stringify(snapshot());
  let running = false;
  let timer: number;
  let generation = 0;
  let blocked = false;
  const pointerHeld = trackPointer();
  function queue() {
    if (blocked) return;
    // Thumbnail hydration and reconnects notify without changing what would be saved.
    if (!running && !localStorage.getItem(pending) && JSON.stringify(snapshot()) === previous) return;
    generation++;
    localStorage.setItem(pending, '1');
    clearTimeout(timer);
    timer = window.setTimeout(save, 900);
  }
  /** Deletes the files of removed references, but only once the committed library no longer lists them. */
  function cleanup() {
    if (!previous) return;
    void flushMediaDeletes(new Set(media((JSON.parse(previous) as Snapshot).refs)));
  }
  function cleanupIfSynced() {
    if (!running && !blocked && !localStorage.getItem(pending)) cleanup();
  }
  function accept(next: string) {
    revision = next;
    localStorage.setItem(base, next);
    localStorage.removeItem(attempted);
  }
  async function push(current: Snapshot) {
    for (;;) {
      const next = localStorage.getItem(attempted) ?? crypto.randomUUID();
      localStorage.setItem(attempted, next);
      try {
        await commit(client, uid, revision, current, next, remote);
        remote = current;
        return accept(next);
      } catch (err) {
        if (!(err instanceof Conflict)) throw err;
        const row = await read();
        if (row.error) throw row.error;
        if (row.data?.revision !== next) throw err;
        // An earlier try with this revision did land. Build on it and send the current edits.
        // What it held is unknown here, so the next write is a whole one.
        accept(next);
        remote = null;
      }
    }
  }
  async function save() {
    if (running || blocked) return;
    // The edit is already marked pending, so closing now still sends it on the next launch.
    if (pointerHeld()) {
      clearTimeout(timer);
      timer = window.setTimeout(save, 900);
      return;
    }
    running = true;
    const start = generation;
    try {
      const current = snapshot();
      const encoded = JSON.stringify(current);
      // An unresolved write may have landed, so send even if the edit was since undone.
      if (encoded !== previous || localStorage.getItem(attempted)) {
        if (current.refs.some(r => r.status === 'saving')) return;
        report('Saving…');
        for (const ref of current.refs) await uploadMedia(ref);
        if (start !== generation) return;
        const confirmed = media(current.refs).filter(hasCloudMedia);
        // Parsed back so later changes to these records cannot alter what is remembered as sent.
        await push({ ...JSON.parse(encoded) as Snapshot, missing: media(current.refs).filter(id => !hasCloudMedia(id)) });
        previous = encoded;
        markMediaUploaded(confirmed);
        localStorage.setItem(accountKey('atelier.confirmed'), JSON.stringify(confirmed));
        void trimCloudOriginals(media(current.refs).reverse());
      }
      if (start === generation) {
        localStorage.removeItem(pending);
        report(missingNotice(current.refs));
        cleanup();
      }
    } catch (err) {
      blocked = err instanceof Conflict;
      report(blocked ? 'Another device saved changes. This Mac’s edits are paused.' : 'Saved on this Mac. Retrying cloud sync…');
      if (!blocked) timer = window.setTimeout(save, 15000);
    } finally {
      running = false;
      if (start !== generation) queue();
    }
  }
  window.addEventListener('atelier-use-cloud', async () => {
    if (!blocked) return;
    const cloud = await read();
    if (cloud.error || !cloud.data) {
      report('Another device saved changes. Couldn’t load the cloud version. Check your connection and try again.');
      return;
    }
    try {
      localStorage.setItem(accountKey('atelier.discarded'), JSON.stringify(snapshot()));
      // Applied on reload, before the stores load and can write over it.
      localStorage.setItem(chosen, JSON.stringify(cloud.data));
    } catch {
      report('Another device saved changes. Couldn’t back up this Mac’s edits, so nothing was discarded.');
      return;
    }
    clearMediaDeletes();
    localStorage.removeItem(attempted);
    localStorage.removeItem(pending);
    location.reload();
  });
  refsStore.subscribe(queue);
  window.addEventListener('atelier-board-save', queue);
  window.addEventListener('online', () => { queue(); cleanupIfSynced(); });
  window.addEventListener('atelier-media-delete', cleanupIfSynced);
  if (dirty) queue();
  if (error) report('Offline. Using this Mac’s library.');
  else if (!dirty) {
    report(missingNotice(snapshot().refs));
    cleanup();
  }
  window.addEventListener('focus', async () => {
    if (running || localStorage.getItem(pending)) return;
    const result = await client.from('desktop_library').select('revision').eq('user_id', uid).maybeSingle();
    if (!result.error && result.data && result.data.revision !== revision && !running && !localStorage.getItem(pending))
      report('New changes available. Reopen Atelier to load them.');
  });
}
