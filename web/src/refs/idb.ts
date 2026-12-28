// Tiny promise wrapper over IndexedDB for reference blobs and metadata. Database "atelier":
// object store "blobs" (keys `${refId}:orig` and `${refId}:thumb`) and "refs" (one metadata
// record per reference, keyPath "id"). Fails soft: when IndexedDB is missing or errors, blobs are
// kept in memory for the session and `put` reports `false`; metadata calls report null / false.

/** Long sides of the small copies of a thumbnail that board previews keep. */
export const PREVIEW_SIZES = [64, 128, 256] as const;
export type BlobKind = 'orig' | 'thumb' | `p${(typeof PREVIEW_SIZES)[number]}`;

export interface BlobStore {
  /** Resolves true when the blob reached IndexedDB, false when it is only held in memory. */
  put(refId: string, kind: BlobKind, blob: Blob): Promise<boolean>;
  get(refId: string, kind: BlobKind): Promise<Blob | undefined>;
  /** Bytes of a cached blob, 0 when there is none. Reads it only if this store has not seen it yet. */
  size(refId: string, kind: BlobKind): Promise<number>;
  /** Removes one cached blob and reports whether persistent deletion succeeded. */
  deleteKind(refId: string, kind: BlobKind): Promise<boolean>;
  /** Removes every blob of a reference. */
  delete(refId: string): Promise<void>;
  /** All metadata records, or null when IndexedDB is unavailable (callers fall back to localStorage). */
  metaAll(): Promise<unknown[] | null>;
  /** Puts and deletes records in ONE transaction. Resolves false (nothing written) on any failure. */
  metaWrite(puts: { id: string }[], deletes: string[]): Promise<boolean>;
  /** Persists a capture's metadata and original together, with no memory-only fallback. */
  putCapture(record: { id: string }, original: Blob, thumb: Blob): Promise<boolean>;
}

const DB_NAME = 'atelier';
const STORE = 'blobs';
const META = 'refs';
const key = (refId: string, kind: BlobKind) => `${refId}:${kind}`;
/** Copies made from a thumbnail: they go whenever it is rewritten or removed. */
const copies = (refId: string) => PREVIEW_SIZES.map((size) => key(refId, `p${size}`));

function openDb(factory: IDBFactory, name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = factory.open(name, 2);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
      if (!req.result.objectStoreNames.contains(META)) req.result.createObjectStore(META, { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'));
    req.onblocked = () => reject(new Error('IndexedDB open blocked'));
  });
}

function run<T>(db: IDBDatabase, store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest[]): Promise<T[]> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const reqs = fn(tx.objectStore(store));
    tx.oncomplete = () => resolve(reqs.map((r) => r.result as T));
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

/** `factory` is injectable for tests; pass null to force the in-memory fallback. */
export function createBlobStore(factory: IDBFactory | null | undefined, name = DB_NAME): BlobStore {
  const memory = new Map<string, Blob>();
  /** Sizes of what was last written, read or removed here, so trimming need not reread blobs. */
  const sizes = new Map<string, number>();
  let dbPromise: Promise<IDBDatabase | null> | null = null;

  const db = (): Promise<IDBDatabase | null> => {
    if (!factory) return Promise.resolve(null);
    dbPromise ??= openDb(factory, name).catch(() => null);
    return dbPromise;
  };

  const store: BlobStore = {
    async putCapture(record, original, thumb) {
      const d = await db();
      if (!d) return false;
      try {
        await new Promise<void>((resolve, reject) => {
          const tx = d.transaction([STORE, META], 'readwrite');
          tx.objectStore(STORE).put(original, key(record.id, 'orig'));
          tx.objectStore(STORE).put(thumb, key(record.id, 'thumb'));
          for (const k of copies(record.id)) tx.objectStore(STORE).delete(k);
          tx.objectStore(META).put(record);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => reject(tx.error);
        });
        sizes.set(key(record.id, 'orig'), original.size);
        sizes.set(key(record.id, 'thumb'), thumb.size);
        return true;
      } catch {
        return false;
      }
    },
    async put(refId, kind, blob) {
      const k = key(refId, kind);
      const stale = kind === 'thumb' ? copies(refId) : [];
      for (const old of stale) memory.delete(old);
      const d = await db();
      if (d) {
        try {
          await run(d, STORE, 'readwrite', (s) => [s.put(blob, k), ...stale.map((old) => s.delete(old))]);
          memory.delete(k);
          sizes.set(k, blob.size);
          return true;
        } catch {
          /* fall through to memory */
        }
      }
      memory.set(k, blob);
      sizes.set(k, blob.size);
      return false;
    },
    async get(refId, kind) {
      const k = key(refId, kind);
      const mem = memory.get(k);
      if (mem) return mem;
      const d = await db();
      if (!d) return undefined;
      try {
        const [v] = await run<unknown>(d, STORE, 'readonly', (s) => [s.get(k)]);
        const blob = v instanceof Blob ? v : undefined;
        sizes.set(k, blob?.size ?? 0);
        return blob;
      } catch {
        return undefined;
      }
    },
    async size(refId, kind) {
      return sizes.get(key(refId, kind)) ?? (await store.get(refId, kind))?.size ?? 0;
    },
    async deleteKind(refId, kind) {
      const k = key(refId, kind);
      const d = await db();
      if (!d) return false;
      try {
        await run(d, STORE, 'readwrite', (s) => [s.delete(k)]);
        memory.delete(k);
        sizes.set(k, 0);
        return true;
      } catch { return false; }
    },
    async delete(refId) {
      const keys = [key(refId, 'orig'), key(refId, 'thumb'), ...copies(refId)];
      for (const k of keys) {
        memory.delete(k);
        sizes.delete(k);
      }
      const d = await db();
      if (!d) return;
      try {
        await run(d, STORE, 'readwrite', (s) => keys.map((k) => s.delete(k)));
      } catch {
        /* nothing more to do */
      }
    },
    async metaAll() {
      const d = await db();
      if (!d) return null;
      try {
        const [rows] = await run<unknown[]>(d, META, 'readonly', (s) => [s.getAll()]);
        return rows;
      } catch {
        return null;
      }
    },
    async metaWrite(puts, deletes) {
      const d = await db();
      if (!d) return false;
      try {
        await run(d, META, 'readwrite', (s) => [...puts.map((p) => s.put(p)), ...deletes.map((id) => s.delete(id))]);
        return true;
      } catch {
        return false;
      }
    },
  };
  return store;
}

function defaultFactory(): IDBFactory | null {
  try {
    return typeof indexedDB === 'undefined' ? null : indexedDB;
  } catch {
    return null;
  }
}

let activeStore = createBlobStore(defaultFactory());
export function configureBlobStore(uid: string): void {
  if (!/^[a-f0-9-]{36}$/i.test(uid)) throw new Error('Invalid user ID');
  activeStore = createBlobStore(defaultFactory(), `atelier-${uid}`);
}
export const blobStore: BlobStore = {
  put: (...args) => activeStore.put(...args),
  get: (...args) => activeStore.get(...args),
  size: (...args) => activeStore.size(...args),
  delete: (...args) => activeStore.delete(...args),
  deleteKind: (...args) => activeStore.deleteKind(...args),
  metaAll: () => activeStore.metaAll(),
  metaWrite: (...args) => activeStore.metaWrite(...args),
  putCapture: (...args) => activeStore.putCapture(...args),
};
