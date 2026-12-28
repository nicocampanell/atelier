import { describe, expect, it, vi } from 'vitest';
import { createBlobStore } from './idb';

/** Minimal in-memory IDBFactory: just enough for open / transaction / put / get / delete. */
function fakeFactory(opts: { failOpen?: boolean; failPut?: boolean } = {}) {
  const stores: Record<string, Map<string, unknown>> = { blobs: new Map(), refs: new Map() };
  const data = stores.blobs;
  const later = (fn: () => void) => queueMicrotask(fn);
  const request = (run: () => unknown, onDone?: () => void, onFail?: () => void) => {
    const req: Record<string, unknown> = { result: undefined };
    later(() => {
      try {
        req.result = run();
        (req.onsuccess as (() => void) | undefined)?.();
        onDone?.();
      } catch (e) {
        req.error = e;
        (req.onerror as (() => void) | undefined)?.();
        onFail?.();
      }
    });
    return req;
  };
  const db = {
    objectStoreNames: { contains: () => true },
    createObjectStore() {},
    transaction() {
      const tx: Record<string, unknown> = {};
      let pending = 0;
      const done = () => {
        if (--pending === 0) later(() => (tx.oncomplete as () => void)?.());
      };
      const wrap = (run: () => unknown) => {
        pending++;
        return request(run, done, () => later(() => (tx.onabort as () => void)?.()));
      };
      tx.objectStore = (name: string) => {
        const m = stores[name];
        return {
          // out-of-line keys for "blobs", keyPath "id" for "refs"
          put: (v: unknown, k?: string) =>
            wrap(() => {
              if (opts.failPut) throw new Error('quota');
              m.set(k ?? (v as { id: string }).id, v);
            }),
          get: (k: string) => wrap(() => m.get(k)),
          getAll: () => wrap(() => [...m.values()]),
          delete: (k: string) => wrap(() => m.delete(k)),
        };
      };
      return tx;
    },
  };
  const factory = {
    open() {
      const req: Record<string, unknown> = { result: db };
      later(() => {
        if (opts.failOpen) {
          req.error = new Error('denied');
          (req.onerror as () => void)();
          return;
        }
        (req.onupgradeneeded as (() => void) | undefined)?.();
        (req.onsuccess as () => void)();
      });
      return req;
    },
  };
  return { factory: factory as unknown as IDBFactory, data, meta: stores.refs };
}

const blob = (s: string) => new Blob([s], { type: 'image/webp' });

describe('createBlobStore with IndexedDB', () => {
  it('puts, gets and deletes under refId:kind keys', async () => {
    const { factory, data } = fakeFactory();
    const s = createBlobStore(factory);
    expect(await s.put('u-1', 'orig', blob('a'))).toBe(true);
    expect(await s.put('u-1', 'thumb', blob('b'))).toBe(true);
    expect([...data.keys()].sort()).toEqual(['u-1:orig', 'u-1:thumb']);
    expect(await (await s.get('u-1', 'orig'))!.text()).toBe('a');
    expect(await s.get('u-2', 'orig')).toBeUndefined();
    expect(await s.deleteKind('u-1', 'orig')).toBe(true);
    expect(await s.get('u-1', 'orig')).toBeUndefined();
    expect(await (await s.get('u-1', 'thumb'))!.text()).toBe('b');
    await s.delete('u-1');
    expect(data.size).toBe(0);
  });
});

describe('metadata records', () => {
  it('persists a desktop capture and original in one transaction', async () => {
    const { factory } = fakeFactory();
    const s = createBlobStore(factory);
    const original = blob('original');
    expect(await s.putCapture({ id: 'u-1' }, original, blob('preview'))).toBe(true);
    expect(await s.metaAll()).toEqual([{ id: 'u-1' }]);
    expect(await (await s.get('u-1', 'orig'))!.text()).toBe('original');
    expect(await createBlobStore(null).putCapture({ id: 'u-2' }, original, original)).toBe(false);
    expect(await createBlobStore(fakeFactory({ failPut: true }).factory).putCapture({ id: 'u-3' }, original, original)).toBe(false);
  });

  it('writes puts and deletes together and reads them back', async () => {
    const { factory, meta } = fakeFactory();
    const s = createBlobStore(factory);
    expect(await s.metaAll()).toEqual([]);
    expect(await s.metaWrite([{ id: 'u-1' }, { id: 'u-2' }], [])).toBe(true);
    expect(await s.metaWrite([{ id: 'u-3' }], ['u-1'])).toBe(true);
    expect([...meta.keys()]).toEqual(['u-2', 'u-3']);
    expect(await s.metaAll()).toEqual([{ id: 'u-2' }, { id: 'u-3' }]);
  });

  it('reports unavailable IndexedDB as null / false so callers can fall back', async () => {
    for (const s of [createBlobStore(null), createBlobStore(fakeFactory({ failOpen: true }).factory)]) {
      expect(await s.metaAll()).toBeNull();
      expect(await s.metaWrite([{ id: 'u-1' }], [])).toBe(false);
    }
    expect(await createBlobStore(fakeFactory({ failPut: true }).factory).metaWrite([{ id: 'u-1' }], [])).toBe(false);
  });
});

describe('blob sizes', () => {
  it('follows writes and removals, and reads an unseen blob only once', async () => {
    const { factory } = fakeFactory();
    await createBlobStore(factory).put('u-1', 'orig', new Blob(['12345']));
    const s = createBlobStore(factory);
    const get = vi.spyOn(s, 'get');
    expect([await s.size('u-1', 'orig'), await s.size('u-1', 'orig'), await s.size('u-2', 'orig'), await s.size('u-2', 'orig')]).toEqual([5, 5, 0, 0]);
    expect(get).toHaveBeenCalledTimes(2);
    await s.put('u-2', 'orig', new Blob(['123']));
    await s.deleteKind('u-1', 'orig');
    expect([await s.size('u-2', 'orig'), await s.size('u-1', 'orig')]).toEqual([3, 0]);
    expect(get).toHaveBeenCalledTimes(2);
    await s.delete('u-2');
    expect(await s.size('u-2', 'orig')).toBe(0);
  });
});

describe('createBlobStore fallbacks', () => {
  it('keeps blobs in memory without IndexedDB', async () => {
    const s = createBlobStore(null);
    expect(await s.put('u-1', 'orig', blob('a'))).toBe(false);
    expect(await (await s.get('u-1', 'orig'))!.text()).toBe('a');
    await s.delete('u-1');
    expect(await s.get('u-1', 'orig')).toBeUndefined();
  });

  it('falls back when open fails', async () => {
    const s = createBlobStore(fakeFactory({ failOpen: true }).factory);
    expect(await s.put('u-1', 'thumb', blob('a'))).toBe(false);
    expect(await s.get('u-1', 'thumb')).toBeDefined();
  });

  it('falls back to memory when a write fails', async () => {
    const s = createBlobStore(fakeFactory({ failPut: true }).factory);
    expect(await s.put('u-1', 'orig', blob('a'))).toBe(false);
    expect(await (await s.get('u-1', 'orig'))!.text()).toBe('a');
  });
});
