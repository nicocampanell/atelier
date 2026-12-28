import type { SupabaseClient } from '@supabase/supabase-js';
import { accountKey } from '../cloud/account';
import { blobStore, configureBlobStore, type BlobKind } from './idb';

let client: SupabaseClient | undefined;
let userId: string | undefined;
const confirmed = new Set<string>();
const uploaded = new Set<string>();

export function configureMedia(next: SupabaseClient, uid: string): void {
  configureBlobStore(uid);
  client = next;
  userId = uid;
  uploaded.clear();
  confirmed.clear();
}

export function markMediaUploaded(ids: string[]): void {
  for (const id of ids) { uploaded.add(id); confirmed.add(id); }
}

function path(id: string, kind: BlobKind): string {
  if (!userId || !/^[a-zA-Z0-9-]{1,128}$/.test(id)) throw new Error('Invalid media ID');
  return `${userId}/desktop/${id}/${kind}`;
}

export function hasCloudMedia(id: string): boolean { return uploaded.has(id); }

/** Uploads a ready reference's files. Does nothing without a local original; see hasCloudMedia. */
export async function uploadMedia(ref: { id: string; kind: string; status: string }): Promise<void> {
  if (!client) throw new Error('Media storage is not configured');
  if (ref.kind !== 'image' && ref.kind !== 'video') return;
  if (ref.status !== 'ready') {
    // Whatever was sent may be the unprocessed file. Send again once ready, if we still can.
    if (uploaded.has(ref.id) && await blobStore.get(ref.id, 'orig')) {
      uploaded.delete(ref.id);
      confirmed.delete(ref.id);
    }
    return;
  }
  if (uploaded.has(ref.id)) return;
  const original = await blobStore.get(ref.id, 'orig');
  if (!original) return;
  for (const [kind, blob] of [['orig', original], ['thumb', await blobStore.get(ref.id, 'thumb')]] as const) {
    if (!blob) continue;
    const { error } = await client.storage.from('atelier-assets').upload(path(ref.id, kind), blob, { upsert: true, contentType: blob.type || 'application/octet-stream' });
    if (error) throw error;
  }
  uploaded.add(ref.id);
}

const deletesKey = () => accountKey('atelier.deletes');
const pendingDeletes = (): string[] => JSON.parse(localStorage.getItem(deletesKey()) ?? '[]');

export function clearMediaDeletes(): void {
  localStorage.removeItem(deletesKey());
}

/** Remembers a removed reference's files for deletion after the next commit. No-op without cloud sync. */
export function queueMediaDelete(id: string): void {
  if (!userId) return;
  try {
    localStorage.setItem(deletesKey(), JSON.stringify([...new Set([...pendingDeletes(), id])]));
  } catch {
    return; // At worst the files stay in Storage.
  }
  dispatchEvent(new Event('atelier-media-delete'));
}

export async function removeMedia(id: string): Promise<void> {
  if (!client) throw new Error('Media storage is not configured');
  const { error } = await client.storage.from('atelier-assets').remove([path(id, 'orig'), path(id, 'thumb')]);
  if (error) throw error;
  uploaded.delete(id);
  confirmed.delete(id);
}

/** Best effort: failures stay queued for the next call. `keep` is what the committed library lists. */
export async function flushMediaDeletes(keep: ReadonlySet<string>): Promise<void> {
  try {
    for (const id of pendingDeletes()) {
      if (keep.has(id)) continue;
      await removeMedia(id);
      localStorage.setItem(deletesKey(), JSON.stringify(pendingDeletes().filter(other => other !== id)));
    }
  } catch {
    /* retried later */
  }
}

export async function getCloudMedia(id: string, kind: BlobKind): Promise<Blob | undefined> {
  if (!client || !uploaded.has(id)) return undefined;
  const { data, error } = await client.storage.from('atelier-assets').download(path(id, kind));
  if (error || !data) return undefined;
  await blobStore.put(id, kind, data);
  if (kind === 'orig') {
    confirmed.delete(id);
    confirmed.add(id);
    void trimCloudOriginals([...confirmed]);
  }
  return data;
}

let trimming: Promise<void> | undefined;
let queued: [ids: string[], maxBytes: number] | undefined;

/** Trim only files whose complete reference snapshot has been committed to the cloud. */
export function trimCloudOriginals(confirmedIds: string[], maxBytes = 256 * 1024 * 1024): Promise<void> {
  // One pass at a time: overlapping passes each count the same excess and delete different files.
  // Calls made during a pass share one more, with the latest list.
  queued = [confirmedIds, maxBytes];
  return trimming ??= (async () => {
    try {
      while (queued) {
        const next = queued;
        queued = undefined;
        await trim(...next);
      }
    } finally {
      trimming = undefined;
    }
  })();
}

async function trim(confirmedIds: string[], maxBytes: number): Promise<void> {
  const entries: { id: string; size: number }[] = [];
  for (const id of confirmedIds) {
    if (!confirmed.has(id)) continue;
    const size = await blobStore.size(id, 'orig');
    if (size) entries.push({ id, size });
  }
  let total = entries.reduce((sum, entry) => sum + entry.size, 0);
  for (const entry of entries) {
    if (total <= maxBytes) break;
    if (!confirmed.has(entry.id)) continue; // it may have changed while sizes were being read
    if (await blobStore.deleteKind(entry.id, 'orig')) total -= entry.size;
  }
}
