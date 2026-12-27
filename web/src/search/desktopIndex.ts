import { getCloudMedia } from '../refs/cloudMedia';
import { refsStore } from '../refs/store';
import { blobStore } from '../refs/idb';
import { meaningfulText } from './meaningfulText';
import type { Reference } from '../types';

// Original files are immutable for a reference ID. Note edits only invalidate text.
export function startIndex() {
  const api = window.atelierSearch ?? window.atelierDesktop!;
  const done = new Map<string,string>();
  let running = false;
  let pending = false;
  async function index(ref: Reference) {
    const { id, kind } = ref;
    let text = meaningfulText(ref).join('\n').slice(0,8192);
    // The pilot's Rust bridge rejects a request holding half a surrogate pair (the cut above can
    // make one). U+FFFD is what Node hashed and embedded for it, so stored vectors stay valid.
    if (window.atelierSearch) text = text.replace(/\p{Surrogate}/gu, '\uFFFD');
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
        // Reconciling drops everything else from the index, so it must be sent again if it returns.
        const ids = new Set(ready.map(r=>r.id));
        for (const id of done.keys()) if (!ids.has(id)) done.delete(id);
        await api.embed({op:'reconcile', ids:[...ids]});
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
