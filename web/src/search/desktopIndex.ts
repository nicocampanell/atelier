import { getCloudMedia } from '../refs/cloudMedia';
import { refsStore } from '../refs/store';
import { blobStore } from '../refs/idb';
import { meaningfulText } from './meaningfulText';
import type { Reference } from '../types';

// Original files are immutable for a reference ID. Note edits only invalidate text.
export function startIndex() {
  const api = window.atelierSearch ?? window.atelierDesktop!;
  // What this page knows to be indexed. The pilot's index is asked about everything else, so a
  // relaunch sends no media for items it already holds.
  const done = new Map<string,string>();
  const asked = new Set<string>();
  // The IDs last reconciled. Rows are only added for these, so the same set has nothing to drop.
  let reconciled: string | undefined;
  let running = false;
  let pending = false;
  function searchText(ref: Reference) {
    let text = meaningfulText(ref).join('\n').slice(0,8192);
    // The pilot's Rust bridge rejects a request holding half a surrogate pair (the cut above can
    // make one). U+FFFD is what Node hashed and embedded for it, so stored vectors stay valid.
    if (window.atelierSearch) text = text.replace(/\p{Surrogate}/gu, '\uFFFD');
    return text;
  }
  async function skipIndexed(refs: Reference[]) {
    const pilot = window.atelierSearch;
    if (!pilot) return;
    const unknown = refs.filter(r => !done.has(r.id) && !asked.has(r.id));
    // The bridge limits a request to 1000 items, and searches queue between requests.
    for (let i = 0; i < unknown.length; i += 500) {
      const items = unknown.slice(i, i + 500).map(r => ({ id: r.id, kind: r.kind, text: searchText(r) }));
      const stale = new Set(await pilot.embed({ op: 'stale', items }));
      for (const { id, text } of items) {
        if (stale.has(id)) asked.add(id);
        else done.set(id, text);
      }
    }
  }
  async function index(ref: Reference) {
    const { id, kind } = ref;
    const text = searchText(ref);
    if (done.get(id) === text) return;
    const row = { op:'index' as const, id, kind, text };
    let payload: Parameters<typeof api.embed>[0] = row;
    if (!done.has(id) && (kind === 'video' || kind === 'image')) {
      try {
        if (kind === 'video') {
          const blob = await blobStore.get(id, 'orig') ?? await getCloudMedia(id, 'orig');
          if (!blob) throw new Error('Missing video');
          const { videoInput } = await import('./videoInput');
          payload = { ...row, video: await videoInput(blob) };
        } else {
          const blob = await blobStore.get(id, 'thumb') ?? await getCloudMedia(id, 'thumb') ?? await blobStore.get(id, 'orig');
          if (!blob) throw new Error('Missing image');
          payload = { ...row, bytes: new Uint8Array(await blob.arrayBuffer()) };
        }
      } catch {
        // Still update the note. Leave media pending for the next retry.
        await api.embed(row);
        return;
      }
    }
    await api.embed(payload);
    done.set(id,text);
  }
  async function drain() {
    pending = true;
    if (running) return;
    running = true;
    try {
      while (pending) {
        pending = false;
        const {list} = refsStore.getSnapshot();
        const ready = list.filter(r => r.userAdded && r.status === 'ready' && !r.ink);
        // Reconciling drops everything else from the index, so it must be asked about or sent again if it returns.
        const ids = new Set(ready.map(r=>r.id));
        for (const id of done.keys()) if (!ids.has(id)) done.delete(id);
        for (const id of asked) if (!ids.has(id)) asked.delete(id);
        // The store notifies for every loaded thumbnail; a large library's ID list is ~200 KB.
        const keep = [...ids];
        if (keep.join() !== reconciled) {
          await api.embed({op:'reconcile', ids:keep});
          reconciled = keep.join();
        }
        // If the question fails, everything is sent, and the worker skips what it has.
        await skipIndexed(ready).catch(() => {});
        for (const ref of ready) {
          if (pending) break;
          try { await index(ref); }
          catch { console.warn('Visual indexing unavailable. Keyword search is still available.'); }
        }
      }
      window.dispatchEvent(new Event('atelier-index-ready'));
    } catch { console.warn('Local search index unavailable.'); }
    finally { running = false; }
  }
  api.onRetryIndex(drain);
  refsStore.subscribe(drain);
  void drain();
}
