import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { blobStore } from './idb';
import { configureMedia, getCloudMedia, hasCloudMedia, markMediaUploaded, removeMedia, trimCloudOriginals, uploadMedia } from './cloudMedia';

const upload = vi.fn();
const download = vi.fn();
const client = { storage: { from: () => ({ upload, download }) } } as unknown as SupabaseClient;
const uid = '12345678-1234-1234-1234-123456789abc';

describe('cloud media', () => {
  beforeEach(() => { configureMedia(client, uid); upload.mockReset(); download.mockReset(); });
  it('uploads originals before marking the reference available and retries failures', async () => {
    await blobStore.put('u-test', 'orig', new Blob(['image'], { type: 'image/png' }));
    upload.mockResolvedValueOnce({ error: new Error('offline') }).mockResolvedValue({ error: null });
    await expect(uploadMedia({ id: 'u-test', kind: 'image', status: 'ready' })).rejects.toThrow('offline');
    await uploadMedia({ id: 'u-test', kind: 'image', status: 'ready' });
    await uploadMedia({ id: 'u-test', kind: 'image', status: 'ready' });
    expect(upload).toHaveBeenCalledTimes(2);
    expect(upload.mock.calls[1][0]).toBe(`${uid}/desktop/u-test/orig`);
  });
  it('retrieves previously uploaded originals on demand', async () => {
    const original = new Blob(['original']);
    markMediaUploaded(['u-restored']);
    download.mockResolvedValue({ data: original, error: null });
    expect(await getCloudMedia('u-restored', 'orig')).toBe(original);
    expect(download).toHaveBeenCalledWith(`${uid}/desktop/u-restored/orig`);
  });
  it('evicts only confirmed originals once the cache exceeds its bound', async () => {
    markMediaUploaded(['u-cloud']);
    const size = vi.spyOn(blobStore, 'size').mockResolvedValue(5);
    const remove = vi.spyOn(blobStore, 'deleteKind').mockResolvedValue(true);
    await trimCloudOriginals(['u-local', 'u-cloud'], 2);
    expect(remove).toHaveBeenCalledExactlyOnceWith('u-cloud', 'orig');
    size.mockRestore();
    remove.mockRestore();
  });
});

describe('cache trimming', () => {
  const cached = new Set<string>();
  const ids = Array.from({ length: 10 }, (_, i) => `u-${i}`);
  beforeEach(() => {
    configureMedia(client, uid);
    cached.clear();
    ids.forEach(id => cached.add(id));
    vi.spyOn(blobStore, 'size').mockImplementation(async id => cached.has(id) ? 1 : 0);
    vi.spyOn(blobStore, 'deleteKind').mockImplementation(async id => { await null; cached.delete(id); return true; });
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it('trims to the bound, no further, when calls overlap with different orders', async () => {
    markMediaUploaded(ids);
    await Promise.all([
      trimCloudOriginals(ids, 7),
      trimCloudOriginals([...ids].reverse(), 7),
      trimCloudOriginals([...ids.slice(5), ...ids.slice(0, 5)], 7),
    ]);
    expect(cached.size).toBe(7);
  });
  it('never deletes an original that is not confirmed in the cloud', async () => {
    markMediaUploaded(ids.slice(0, 4));
    await trimCloudOriginals(ids, 0);
    expect([...cached]).toEqual(ids.slice(4));
  });
  it('keeps an original that stops being confirmed while a trim is under way', async () => {
    await blobStore.put('u-0', 'orig', new Blob(['edited']));
    markMediaUploaded(ids);
    const trimmed = trimCloudOriginals(ids, 0);
    await uploadMedia({ id: 'u-0', kind: 'image', status: 'failed' });
    await trimmed;
    expect([...cached]).toEqual(['u-0']);
  });
});

describe('cloud media availability', () => {
  const remove = vi.fn();
  const storage = { storage: { from: () => ({ upload, remove }) } } as unknown as SupabaseClient;
  beforeEach(() => { configureMedia(storage, uid); upload.mockReset().mockResolvedValue({ error: null }); remove.mockReset(); });

  it('skips a reference whose original is missing', async () => {
    await uploadMedia({ id: 'u-missing', kind: 'video', status: 'ready' });
    expect(upload).not.toHaveBeenCalled();
    expect(hasCloudMedia('u-missing')).toBe(false);
  });
  it('uploads again after a non-ready reference becomes ready', async () => {
    await blobStore.put('u-raw', 'orig', new Blob(['raw']));
    markMediaUploaded(['u-raw']);
    await uploadMedia({ id: 'u-raw', kind: 'image', status: 'failed' });
    expect(upload).not.toHaveBeenCalled();
    expect(hasCloudMedia('u-raw')).toBe(false);
    await uploadMedia({ id: 'u-raw', kind: 'image', status: 'ready' });
    expect(upload).toHaveBeenCalledOnce();
  });
  it('removes both files and only forgets them on success', async () => {
    markMediaUploaded(['u-old']);
    remove.mockResolvedValueOnce({ error: new Error('offline') }).mockResolvedValue({ error: null });
    await expect(removeMedia('u-old')).rejects.toThrow('offline');
    expect(hasCloudMedia('u-old')).toBe(true);
    await removeMedia('u-old');
    expect(remove).toHaveBeenLastCalledWith([`${uid}/desktop/u-old/orig`, `${uid}/desktop/u-old/thumb`]);
    expect(hasCloudMedia('u-old')).toBe(false);
  });
});
