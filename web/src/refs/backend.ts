// Backend connection status and the sync of locally processed references to the backend.
// Everything works without a backend: items simply stay `sync: 'local'`.

import { useSyncExternalStore } from 'react';
import {
  ApiClientError,
  deleteSave,
  fetchAsset,
  getSave,
  health,
  listSaves,
  putThumbnail,
  retrySave,
  saveLink,
  uploadImage,
  writeToken,
  type Save,
} from '../api/client';
import type { BackendStatus } from './contracts';
import { blobStore } from './idb';
import { isDownscaled, makeThumb } from './image';
import { LINK_SIZE, ensureOriginal, refsInternal, setRemoteOriginal } from './store';

export const POLL_INTERVAL_MS = 1000;
export const POLL_MAX_ATTEMPTS = 90;

/* ------------------------------------------------------------------ */
/* Status                                                              */
/* ------------------------------------------------------------------ */

// Nothing from api/client.ts may run at import time: client.ts re-exports from this module.
const hasStoredToken = (() => {
  try {
    return !!globalThis.localStorage?.getItem('atelier-token');
  } catch {
    return false;
  }
})();
let status: BackendStatus = hasStoredToken ? 'checking' : 'off';
const listeners = new Set<() => void>();
let checkId = 0;
/** Bumped on disconnect so in-flight syncs stop. */
let epoch = 0;
const syncing = new Set<string>();
const deleting = new Set<string>();
export function markServerDeleting(id: string): void { deleting.add(id); }
export function cancelServerDeleting(id: string): void { deleting.delete(id); }

function setStatus(next: BackendStatus): void {
  if (next === status) return;
  status = next;
  for (const l of [...listeners]) l();
}

export function getBackendStatus(): BackendStatus {
  return status;
}

export function useBackendStatus(): BackendStatus {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    () => status,
    () => status,
  );
}

async function checkConnection(): Promise<BackendStatus> {
  const id = ++checkId;
  const done = (s: BackendStatus) => {
    if (id === checkId) setStatus(s);
    return id === checkId ? s : status;
  };
  setStatus('checking');
  try {
    await health();
  } catch {
    return done('unreachable');
  }
  try {
    await listSaves(1);
  } catch (e) {
    return done(e instanceof ApiClientError && (e.status === 401 || e.status === 403) ? 'unauthorized' : 'unreachable');
  }
  const result = done('connected');
  if (result === 'connected') void refreshServerSaves();
  return result;
}

let refreshRunning: Promise<boolean> | null = null;
let lastListing = '';
/** Coalesce refreshes so an older listing cannot undo a newer reconciliation. */
/** Resolves true when the listing differs from the last one, which keeps the poll fast. */
export function refreshServerSaves(): Promise<boolean> {
  if (refreshRunning) return refreshRunning;
  refreshRunning = loadServerSaves().finally(() => { refreshRunning = null; });
  return refreshRunning;
}

async function loadServerSaves(): Promise<boolean> {
  const myEpoch = epoch;
  const before = refsInternal.allUsers().filter((ref) => ref.serverId).map((ref) => ({ id: ref.id, serverId: ref.serverId! }));
  const seen = new Set<string>();
  try {
    const saves: Save[] = [];
    let cursor: string | undefined;
    do {
      const page = await listSaves(100, cursor);
      if (myEpoch !== epoch) return false;
      saves.push(...page.saves);
      cursor = page.next ?? undefined;
    } while (cursor);
    const listing = JSON.stringify(saves);
    // A save still being processed will change soon. The age limit stops a stuck one counting forever.
    const changed = listing !== lastListing || saves.some((s) => (s.status === 'accepted' || s.status === 'processing') && Date.now() - Date.parse(s.createdAt) < 5 * 60_000);
    lastListing = listing;
    // add() prepends: import oldest first so recent captures remain at the top.
    for (const save of saves.reverse()) {
      seen.add(save.id);
      if (deleting.has(save.id)) continue;
      const existing = refsInternal.allUsers().find((r) => r.serverId === save.id);
      if (existing && (refsInternal.isHidden(existing.id) || syncing.has(existing.id))) continue;
      const kind = save.kind === 'image' ? 'image' : save.kind === 'video' ? 'video' : save.kind === 'note' ? 'note' : 'link';
      const id = existing?.id ?? `u-server-${save.id}`;
      const status = save.status === 'ready' ? 'ready' : save.status === 'failed' ? 'failed' : 'saving';
      const sync = save.status === 'ready' ? 'synced' : save.status === 'failed' ? 'failed' : 'syncing';
      const source = save.sourceUrl ? (() => { try { return new URL(save.sourceUrl).hostname.replace(/^www\./, ''); } catch { return 'Saved'; } })() : 'Saved';
      const serverTags = save.tags ?? [];
      if (existing) {
        const tags = serverTags.some((t) => !existing.tags.includes(t)) ? [...new Set([...existing.tags, ...serverTags])] : existing.tags;
        refsInternal.update(id, { title: save.title || existing.title, source, tags, body: save.description ?? undefined, url: save.sourceUrl ?? undefined, status, sync, error: save.status === 'failed' ? save.error ?? 'Processing failed.' : undefined });
      } else {
        refsInternal.add({ id, kind, title: save.title || 'Untitled', source, tags: serverTags, color: '#e9e6e0', w: LINK_SIZE.w, h: kind === 'image' || kind === 'video' ? 200 : LINK_SIZE.h, body: save.description ?? undefined, url: save.sourceUrl ?? undefined, serverId: save.id, status, sync, error: save.status === 'failed' ? save.error ?? 'Processing failed.' : undefined });
      }
      if (save.previewUrl && !refsInternal.getAny(id)?.thumbSrc) queueThumbnail(id, save);
    }
    if (myEpoch !== epoch) return false;
    for (const ref of before) {
      if (!seen.has(ref.serverId) && !deleting.has(ref.serverId) && !refsInternal.isHidden(ref.id) && !syncing.has(ref.id)) {
        refsInternal.purge(ref.id);
        void blobStore.delete(ref.id);
      }
    }
    for (const id of deleting) if (!seen.has(id)) deleting.delete(id);
    return changed;
  } catch {
    /* A failed or incomplete listing must never remove local references. */
    return false;
  }
}

export async function connectBackend(token: string): Promise<BackendStatus> {
  const t = token.trim();
  if (!t) {
    disconnectBackend();
    return 'off';
  }
  writeToken(t);
  return checkConnection();
}

export function disconnectBackend(): void {
  writeToken(null);
  checkId++;
  epoch++;
  for (const id of syncing) {
    refsInternal.update(id, { sync: 'failed', error: 'Not synced: disconnected from the backend.' });
  }
  syncing.clear();
  thumbQueue.clear();
  setStatus('off');
}

/* ------------------------------------------------------------------ */
/* Sync                                                                */
/* ------------------------------------------------------------------ */

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function failMessage(e: unknown): string {
  if (e instanceof ApiClientError) {
    if (e.status === 401 || e.status === 403) {
      setStatus('unauthorized');
      return "Not synced: the backend didn't accept the access token.";
    }
    // A dev proxy (or gateway) in front of a stopped backend answers 502/503/504 instead of failing the fetch.
    if (e.code === 'network_error' || e.status === 502 || e.status === 503 || e.status === 504) {
      if (status === 'connected') setStatus('unreachable');
      return "Not synced: couldn't reach the backend.";
    }
    return `Not synced: ${e.message}`;
  }
  return 'Not synced: something went wrong.';
}

const EXT: Record<string, string> = { 'image/webp': 'webp', 'image/png': 'png', 'image/gif': 'gif', 'image/jpeg': 'jpg', 'video/mp4': 'mp4', 'video/webm': 'webm' };

/** Stores this device's thumbnail beside a fresh upload. Best effort: a later download backfills it. */
async function sendThumbnail(id: string, save: Save): Promise<void> {
  const asset = /^\/api\/assets\/([^/?#]+)/.exec(save.previewUrl ?? '');
  const original = asset && await blobStore.get(id, 'orig');
  if (!asset || !original || original.type === 'image/gif') return;
  const thumb = await makeThumb(original);
  if (thumb) await putThumbnail(decodeURIComponent(asset[1]), thumb);
}

/** Waits for the backend to finish processing a save, polling once a second for up to 90 s. */
async function pollSave(initial: Save, id: string, myEpoch: number): Promise<Save | null> {
  let save = initial;
  for (let attempt = 0; ; attempt++) {
    if (save.status === 'ready' || save.status === 'failed') return save;
    if (attempt >= POLL_MAX_ATTEMPTS) return null;
    await sleep(POLL_INTERVAL_MS);
    if (epoch !== myEpoch) return null;
    save = await getSave(id);
  }
}

/** A few downloads at a time (each is decoded), and never two for one reference. */
const thumbQueue = new Map<string, Save>();
const fetching = new Set<string>();
const THUMB_CONCURRENCY = 6;

function queueThumbnail(id: string, save: Save): void {
  if (!fetching.has(id)) thumbQueue.set(id, save);
  drainThumbnails();
}

function drainThumbnails(): void {
  for (const [id, save] of thumbQueue) {
    if (fetching.size >= THUMB_CONCURRENCY) return;
    thumbQueue.delete(id);
    fetching.add(id);
    void fetchThumbnail(id, save).catch(() => {}).finally(() => {
      fetching.delete(id);
      drainThumbnails();
    });
  }
}

/**
 * The stored thumbnail of an image save. Saves from before thumbnails answer with the original:
 * shrink it here and send the copy back, so the next device downloads that instead.
 */
async function assetThumbnail(assetId: string): Promise<Blob> {
  const blob = await fetchAsset(assetId, 'thumb');
  // A GIF stays whole, to keep moving.
  if (!blob.type.startsWith('image/') || blob.type === 'image/gif') return blob;
  const small = await makeThumb(blob).catch(() => null);
  if (!small) return blob;
  // Best effort: an older server or a dropped connection means another device tries again.
  void putThumbnail(assetId, small).catch(() => {});
  return small;
}

/** The full-size image of a synced save, fetched when a card is zoomed or opened. */
async function fetchOriginal(id: string): Promise<Blob | undefined> {
  const ref = refsInternal.getAny(id);
  if (status !== 'connected' || !ref?.serverId || ref.kind !== 'image') return undefined;
  try {
    // A cache from before thumbnails already holds the original as its thumbnail.
    const thumb = await blobStore.get(id, 'thumb');
    if (!thumb || !(await isDownscaled(thumb))) return undefined;
    const asset = /^\/api\/assets\/([^/?#]+)/.exec((await getSave(ref.serverId)).previewUrl ?? '');
    if (!asset) return undefined;
    const blob = await fetchAsset(decodeURIComponent(asset[1]));
    if (!blob.type.startsWith('image/') || !refsInternal.getAny(id)) return undefined;
    await blobStore.put(id, 'orig', blob);
    return blob;
  } catch {
    return undefined; // the thumbnail stays on screen
  }
}
setRemoteOriginal(fetchOriginal);

async function fetchThumbnail(id: string, save: Save): Promise<void> {
  const preview = save.previewUrl;
  if (!preview) return;
  let blob: Blob | null = null;
  const asset = /^\/api\/assets\/([^/?#]+)/.exec(preview);
  if (asset) {
    blob = await assetThumbnail(decodeURIComponent(asset[1]));
  } else if (/^https?:\/\//i.test(preview)) {
    // Third-party image: never send the access token there.
    try {
      const res = await fetch(preview, { credentials: 'omit' });
      if (res.ok) blob = await res.blob();
    } catch {
      /* CORS or network: no thumbnail */
    }
  }
  if (!refsInternal.getAny(id)) return;
  if (!blob || !blob.type.startsWith('image/')) {
    // Hosts without CORS (e.g. Pinterest's i.pinimg.com) can't be fetched but still render in an <img>.
    if (!asset && /^https?:\/\//i.test(preview)) refsInternal.update(id, { thumbSrc: preview });
    return;
  }
  await blobStore.put(id, 'thumb', blob);
  refsInternal.setHasBlob(id, true);
  const url = URL.createObjectURL(blob);
  if (!refsInternal.update(id, { thumbSrc: url })) URL.revokeObjectURL(url);
}

/**
 * Syncs one ready image or link to the backend (no-op when not connected). Resumes from an
 * existing serverId; with `retry`, a failed Save is retried on the server first.
 * Never throws; outcomes land on the reference (`sync`, `error`).
 */
export async function syncRef(id: string, opts: { retry?: boolean } = {}): Promise<void> {
  const ref = refsInternal.getAny(id);
  if (!ref || ref.status !== 'ready' || (ref.kind !== 'image' && ref.kind !== 'video' && ref.kind !== 'link') || syncing.has(id)) return;
  if (status !== 'connected') {
    if (opts.retry) refsInternal.update(id, { sync: 'failed', error: "Not synced: the backend isn't connected." });
    return;
  }

  const myEpoch = epoch;
  syncing.add(id);
  refsInternal.update(id, {
    sync: 'syncing',
    error: ref.error?.startsWith('Not synced') ? undefined : ref.error,
  });
  const stillMine = () => epoch === myEpoch;
  try {
    let serverId = ref.serverId;
    let save: Save;
    if (!serverId) {
      if (ref.kind === 'image' || ref.kind === 'video') {
        const blob = await blobStore.get(id, 'orig');
        if (!blob) throw new ApiClientError('missing_file', 'the original file is missing.', 0);
        const ext = EXT[blob.type] ?? 'bin';
        const file = new File([blob], `${ref.title || 'image'}.${ext}`, { type: blob.type });
        save = ref.kind === 'video'
          ? await uploadImage(file, ref.title, id, 'video')
          : await uploadImage(file, ref.title, id);
      } else {
        if (!ref.url) throw new ApiClientError('bad_request', 'the link has no address.', 0);
        save = await saveLink(ref.url, undefined, id);
      }
      serverId = save.id;
      if (!stillMine()) return;
      if (!refsInternal.getAny(id)) {
        // Removed while uploading: don't leave an orphan on the server.
        deleteSave(save.id).catch(() => {});
        return;
      }
      refsInternal.update(id, { serverId });
      if (ref.kind === 'image') void sendThumbnail(id, save).catch(() => {});
    } else {
      save = await getSave(serverId);
      if (opts.retry && save.status === 'failed') save = await retrySave(serverId);
    }

    const final = await pollSave(save, serverId, myEpoch);
    if (!stillMine() || !refsInternal.getAny(id)) return;
    if (!final) {
      refsInternal.update(id, { sync: 'failed', error: 'Not synced: the backend is still working on it. Retry to check again.' });
      return;
    }
    if (final.status === 'failed') {
      refsInternal.update(id, { sync: 'failed', error: `Not synced: ${final.error || "the backend couldn't process it."}` });
      return;
    }

    if (ref.kind === 'link') {
      const patch: { title?: string; body?: string } = {};
      if (final.title.trim()) patch.title = final.title.trim();
      if (final.description?.trim()) patch.body = final.description.trim();
      refsInternal.update(id, patch);
      try {
        await fetchThumbnail(id, final);
      } catch {
        /* a missing preview must not fail the sync */
      }
      if (!stillMine()) return;
    }
    refsInternal.update(id, { sync: 'synced' });
  } catch (e) {
    if (stillMine()) refsInternal.update(id, { sync: 'failed', error: failMessage(e) });
  } finally {
    if (stillMine()) syncing.delete(id);
  }
}

/** Test helper: forget in-flight syncs and go back to a given status. */
export function _resetBackendForTests(next: BackendStatus = 'off'): void {
  epoch++;
  checkId++;
  syncing.clear();
  deleting.clear();
  thumbQueue.clear();
  status = next;
  for (const l of [...listeners]) l();
}

if (status === 'checking') setTimeout(() => void checkConnection(), 0);

const videoLoads = new Map<string, Promise<string | undefined>>();

/** Load an original video on demand, including videos saved on another device. */
export function ensureVideoOriginal(id: string): Promise<string | undefined> {
  const existing = videoLoads.get(id);
  if (existing) return existing;
  const pending = loadVideoOriginal(id).finally(() => videoLoads.delete(id));
  videoLoads.set(id, pending);
  return pending;
}

async function loadVideoOriginal(id: string): Promise<string | undefined> {
  const local = await ensureOriginal(id);
  if (local) return local;
  const ref = refsInternal.getAny(id);
  if (!ref || ref.kind !== 'video' || !ref.serverId) return undefined;
  const save = await getSave(ref.serverId);
  const asset = /^\/api\/assets\/([^/?#]+)$/.exec(save.asset?.url ?? '');
  if (!asset) throw new Error('The saved video is unavailable.');
  const blob = await fetchAsset(decodeURIComponent(asset[1]));
  if (!blob.type.startsWith('video/')) throw new Error('The saved video could not be read.');
  if (!refsInternal.getAny(id)) return undefined;
  const kept = await blobStore.put(id, 'orig', blob);
  if (!refsInternal.getAny(id)) {
    void blobStore.delete(id);
    return undefined;
  }
  if (kept) refsInternal.setHasBlob(id, true);
  const src = URL.createObjectURL(blob);
  if (refsInternal.update(id, { src })) return src;
  URL.revokeObjectURL(src);
  return undefined;
}
