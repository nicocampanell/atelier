import type { SupabaseClient } from '@supabase/supabase-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ blobs: new Map<string, Blob>(), meta: new Map<string, { id: string }>() }));
vi.mock('../refs/idb', () => ({
  configureBlobStore: () => {},
  blobStore: {
    put: async (id: string, kind: string, blob: Blob) => { db.blobs.set(`${id}:${kind}`, blob); return true; },
    get: async (id: string, kind: string) => db.blobs.get(`${id}:${kind}`),
    size: async (id: string, kind: string) => db.blobs.get(`${id}:${kind}`)?.size ?? 0,
    delete: async (id: string) => { db.blobs.delete(`${id}:orig`); db.blobs.delete(`${id}:thumb`); },
    deleteKind: async (id: string, kind: string) => db.blobs.delete(`${id}:${kind}`),
    metaAll: async () => [...db.meta.values()],
    metaWrite: async (puts: { id: string }[], deletes: string[]) => {
      for (const row of puts) db.meta.set(row.id, row);
      for (const id of deletes) db.meta.delete(id);
      return true;
    },
    putCapture: async () => false,
  },
}));

const uid = '12345678-1234-1234-1234-123456789abc';
const key = (name: string) => `${name}.${uid}`;
type Row = { revision: string; snapshot: { version: 1; boards: string | null; seen: null; refs: Record<string, unknown>[]; missing?: string[] } };

const server = { row: null as Row | null, offline: false, loseReply: false, hung: false, noPatch: false, badMerge: false };
let rpcCalls = 0;
const patches: { fields: Record<string, unknown>; upsert: { id: string }[]; remove: string[] }[] = [];
const upload = vi.fn(async (_path: string) => ({ error: null }));
const remove = vi.fn(async (_paths: string[]) => ({ error: server.offline ? new Error('offline') : null }));
const client = {
  from: () => {
    const filters: Record<string, string> = {};
    let write: { kind: 'update' | 'insert'; value: Row } | undefined;
    let limit: AbortSignal | undefined;
    const query = {
      select: () => query,
      update: (value: Row) => { write = { kind: 'update', value }; return query; },
      insert: (value: Row) => { write = { kind: 'insert', value }; return query; },
      eq: (column: string, value: string) => { filters[column] = value; return query; },
      abortSignal: (signal: AbortSignal) => { limit = signal; return query; },
      maybeSingle: async () => {
        if (server.hung) return new Promise<{ data: null; error: unknown }>((resolve) => {
          limit?.addEventListener('abort', () => resolve({ data: null, error: limit!.reason }));
        });
        if (server.offline) return { data: null, error: new Error('offline') };
        if (!write) return { data: structuredClone(server.row), error: null };
        if (write.kind === 'insert' && server.row) return { data: null, error: { code: '23505' } };
        if (write.kind === 'update' && server.row?.revision !== filters.revision) return { data: null, error: null };
        server.row = structuredClone({ revision: write.value.revision, snapshot: write.value.snapshot });
        if (server.loseReply) { server.loseReply = false; return { data: null, error: new Error('connection lost') }; }
        return { data: { revision: server.row.revision }, error: null };
      },
    };
    return query;
  },
  rpc: async (_fn: string, args: { expected: string; next: string; fields: Record<string, unknown>; upsert: { id: string }[]; remove: string[]; ids_hash: string }) => {
    if (server.offline) return { data: null, error: { code: '', message: 'offline' } };
    rpcCalls++;
    if (server.noPatch) return { data: null, error: { code: 'PGRST202', message: 'no such function' } };
    if (server.row?.revision !== args.expected) return { data: null, error: null };
    if (server.badMerge) return { data: null, error: { code: 'P0001', message: 'does not match' } };
    patches.push(structuredClone(args));
    const held = server.row.snapshot.refs as { id: string }[];
    const changed = new Map(args.upsert.map(r => [r.id, r]));
    const refs = [...args.upsert.filter(r => !held.some(h => h.id === r.id)),
      ...held.filter(h => !args.remove.includes(h.id)).map(h => changed.get(h.id) ?? h)];
    server.row = structuredClone({ revision: args.next, snapshot: { ...server.row.snapshot, ...args.fields, refs } });
    if (server.loseReply) { server.loseReply = false; return { data: null, error: { code: '', message: 'connection lost' } }; }
    return { data: args.next, error: null };
  },
  storage: { from: () => ({ upload, remove, download: async () => ({ data: null, error: new Error('none') }) }) },
} as unknown as SupabaseClient;

const layout = (name: string) => JSON.stringify({ version: 1, boards: [], items: {}, name });
const ref = (id: string, over: Record<string, unknown> = {}) =>
  ({ id, kind: 'image', title: id, source: 'Upload', tags: [], color: '#fff', w: 1, h: 1, status: 'ready', ...over });
const cloud = (refs: Record<string, unknown>[] = [], revision = 'r1'): Row =>
  ({ revision, snapshot: { version: 1, boards: layout('cloud'), seen: null, refs } });

let listeners: [string, EventListenerOrEventListenerObject][] = [];
const report = vi.fn();
const reload = vi.fn();

async function launch() {
  for (const [type, fn] of listeners.splice(0)) window.removeEventListener(type, fn);
  vi.clearAllTimers();
  vi.resetModules();
  const { openLibrary } = await import('./library');
  await openLibrary(client, uid, report);
  return import('../refs/store');
}
const realTimeout = setTimeout;
/** Also lets real time pass once: hashing resolves off the fake clock. */
async function settle(ms = 1000) {
  await vi.advanceTimersByTimeAsync(ms);
  await new Promise(resolve => realTimeout(resolve, 5));
  await vi.advanceTimersByTimeAsync(0);
}
function edit(name: string) {
  localStorage.setItem(key('atelier.boards.v1'), layout(name));
  window.dispatchEvent(new Event('atelier-board-save'));
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  db.blobs.clear();
  db.meta.clear();
  Object.assign(server, { row: cloud(), offline: false, loseReply: false, hung: false, noPatch: false, badMerge: false });
  patches.length = 0;
  rpcCalls = 0;
  upload.mockClear(); remove.mockClear(); report.mockClear(); reload.mockClear();
  vi.stubGlobal('location', { reload });
  const add = window.addEventListener.bind(window);
  vi.spyOn(window, 'addEventListener').mockImplementation((type: string, fn: EventListenerOrEventListenerObject) => {
    listeners.push([type, fn]);
    add(type, fn);
  });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('missing originals', () => {
  it('still commits, uploads only what it has, and names what is missing', async () => {
    await launch();
    db.blobs.set('u-have:orig', new Blob(['x']));
    db.blobs.set('u-raw:orig', new Blob(['raw']));
    const { refsInternal } = await import('../refs/store');
    refsInternal.add(ref('u-have') as never);
    refsInternal.add(ref('u-gone', { kind: 'video', title: 'Lost clip', status: 'failed' }) as never);
    refsInternal.add(ref('u-remote', { src: 'https://example.com/a.png' }) as never);
    refsInternal.add(ref('u-raw', { status: 'failed' }) as never);
    await settle();
    expect(server.row!.snapshot.refs).toHaveLength(4);
    expect([...server.row!.snapshot.missing!].sort()).toEqual(['u-gone', 'u-raw', 'u-remote']);
    expect(upload.mock.calls.map(c => c[0])).toEqual([`${uid}/desktop/u-have/orig`]);
    expect(JSON.parse(localStorage.getItem(key('atelier.confirmed'))!)).toEqual(['u-have']);
    expect(report.mock.lastCall![0]).toContain('Lost clip');

    await launch();
    const { hasCloudMedia } = await import('../refs/cloudMedia');
    expect([hasCloudMedia('u-have'), hasCloudMedia('u-remote'), hasCloudMedia('u-raw')]).toEqual([true, false, false]);
  });
});

describe('restore', () => {
  it('writes only the records that differ from the local copy', async () => {
    server.row = cloud([ref('u-a', { tags: ['x'] }), ref('u-b')]);
    await launch();
    const { blobStore } = await import('../refs/idb');
    // The same records with their keys in another order, one edit, one removal.
    const reordered = (row: Record<string, unknown>) => Object.fromEntries(Object.entries(row).reverse());
    for (const [id, row] of db.meta) db.meta.set(id, reordered(row as Record<string, unknown>) as { id: string });
    db.meta.set('u-old', { id: 'u-old' });
    server.row = cloud([ref('u-a', { tags: ['x'] }), ref('u-b', { title: 'renamed' })], 'r2');
    const write = vi.spyOn(blobStore, 'metaWrite');
    await launch();
    expect(write.mock.calls[0]).toEqual([[expect.objectContaining({ id: 'u-b', title: 'renamed' })], ['u-old']]);
    expect([...db.meta.keys()].sort()).toEqual(['u-a', 'u-b']);
  });
});

it.each<[string, Record<string, unknown>, Record<string, unknown>]>([
  ['a Blob where the cloud has an empty object', { field: {} }, { field: new Blob(['x']) }],
  ['a Date where the cloud has an empty object', { field: {} }, { field: new Date(0) }],
  ['a key held as undefined', {}, { src: undefined }],
  ['null against a missing key', { field: null }, {}],
  ['an array where the cloud has an object', { field: { 0: 'a' } }, { field: ['a'] }],
  ['a number held as text', { field: 1 }, { field: '1' }],
  ['a shorter list', { tags: ['a', 'b'] }, { tags: ['a'] }],
])('rewrites a record holding %s', async (_name, inCloud, inCache) => {
  server.row = cloud([ref('u-a', inCloud)]);
  await launch();
  db.meta.set('u-a', ref('u-a', inCache));
  const { blobStore } = await import('../refs/idb');
  const write = vi.spyOn(blobStore, 'metaWrite');
  await launch();
  expect(write.mock.calls[0][0]).toHaveLength(1);
});

it('opens the cached library when the server never answers, and only then gives up waiting', async () => {
  server.row = cloud([ref('u-a')]);
  await launch();
  server.hung = true;
  const controller = new AbortController();
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
  let opened: Awaited<ReturnType<typeof launch>> | undefined;
  void launch().then((store) => { opened = store; });
  await settle(100);
  expect(opened).toBeUndefined();
  controller.abort();
  await vi.waitFor(() => expect(opened).toBeDefined());
  expect(timeout).toHaveBeenCalledWith(15_000);
  expect(opened!.refsStore.has('u-a')).toBe(true);
});

describe('lost replies', () => {
  it('recognizes its own write on retry and sends newer edits', async () => {
    await launch();
    server.loseReply = true;
    edit('first');
    await settle();
    edit('second');
    await settle();
    expect(server.row!.snapshot.boards).toBe(layout('second'));
    expect(localStorage.getItem(key('atelier.revision'))).toBe(server.row!.revision);
    expect(localStorage.getItem(key('atelier.pending'))).toBeNull();
    expect(report.mock.calls.flat().join()).not.toContain('Another device');
  });

  it('adopts the landed revision after a restart', async () => {
    server.row = null;
    await launch();
    server.loseReply = true;
    edit('first');
    await settle();
    await launch();
    await settle();
    expect(localStorage.getItem(key('atelier.pending'))).toBeNull();
    expect(report.mock.calls.flat().join()).not.toContain('Another device');
  });

  it('does not restore an edit that was undone before the retry', async () => {
    await launch();
    edit('original');
    await settle();
    server.loseReply = true;
    edit('mistake');
    await settle();
    edit('original');
    await settle();
    expect(server.row!.snapshot.boards).toBe(layout('original'));
  });
});

describe('use cloud version', () => {
  async function conflict() {
    await launch();
    server.row = cloud([], 'other-device');
    edit('mine');
    await settle();
    expect(report.mock.lastCall![0]).toContain('Another device');
  }

  it('keeps the conflict and local edits while offline', async () => {
    await conflict();
    server.offline = true;
    window.dispatchEvent(new Event('atelier-use-cloud'));
    await settle();
    expect(reload).not.toHaveBeenCalled();
    expect(localStorage.getItem(key('atelier.pending'))).toBe('1');
    expect(report.mock.lastCall![0]).toMatch(/^Another device.*connection/);
  });

  it('backs up local edits and applies the fetched row even if the reload is offline', async () => {
    await conflict();
    window.dispatchEvent(new Event('atelier-use-cloud'));
    await settle();
    expect(reload).toHaveBeenCalledOnce();
    expect(JSON.parse(localStorage.getItem(key('atelier.discarded'))!).boards).toBe(layout('mine'));
    server.offline = true;
    await launch();
    expect(localStorage.getItem(key('atelier.boards.v1'))).toBe(layout('cloud'));
    expect(localStorage.getItem(key('atelier.revision'))).toBe('other-device');
    expect(localStorage.getItem(key('atelier.chosen'))).toBeNull();
  });
});

describe('unchanged snapshots', () => {
  it('are not marked unsaved', async () => {
    await launch();
    window.dispatchEvent(new Event('online'));
    window.dispatchEvent(new Event('atelier-board-save'));
    expect(localStorage.getItem(key('atelier.pending'))).toBeNull();
    edit('changed');
    expect(localStorage.getItem(key('atelier.pending'))).toBe('1');
  });
});

describe('removed media', () => {
  it('is deleted only after a commit without it, and retried if that fails', async () => {
    server.row = cloud([ref('u-old')]);
    await launch();
    await settle();
    const { removeRef } = await import('../refs/actions');

    const handle = removeRef('u-old')!;
    await settle();
    expect(server.row!.snapshot.refs).toHaveLength(0);
    expect(remove).not.toHaveBeenCalled(); // still undoable

    remove.mockResolvedValueOnce({ error: new Error('busy') });
    handle.commit();
    await settle();
    expect(remove).toHaveBeenCalledWith([`${uid}/desktop/u-old/orig`, `${uid}/desktop/u-old/thumb`]);
    expect(localStorage.getItem(key('atelier.deletes'))).toBe('["u-old"]');

    window.dispatchEvent(new Event('online'));
    await settle();
    expect(localStorage.getItem(key('atelier.deletes'))).toBe('[]');
  });

  it('waits while the removal is uncommitted', async () => {
    server.row = cloud([ref('u-old')]);
    await launch();
    const { removeRef } = await import('../refs/actions');
    server.offline = true;
    removeRef('u-old')!.commit();
    await settle();
    expect(remove).not.toHaveBeenCalled();
    server.offline = false;
    await settle(15000);
    expect(remove).toHaveBeenCalledOnce();
  });
});

describe('pointer gestures', () => {
  const pointer = (type: string, buttons = 1) => window.dispatchEvent(Object.assign(new Event(type), { buttons }));
  const sent = () => server.row!.snapshot.boards;
  /** A drag that rests long enough between moves to upload each position, were it not held. */
  async function drag() {
    pointer('pointerdown');
    for (const step of ['one', 'two', 'three']) {
      pointer('pointermove');
      edit(step);
      await settle(2000);
    }
  }

  it('uploads only the final position, after release', async () => {
    await launch();
    await drag();
    expect(sent()).toBe(layout('cloud'));
    pointer('pointerup', 0);
    await settle();
    expect(sent()).toBe(layout('three'));
  });

  it.each([
    ['the gesture is cancelled', () => pointer('pointercancel', 0)],
    ['the window loses focus', () => window.dispatchEvent(new Event('blur'))],
    ['a release went unheard', () => pointer('pointermove', 0)],
    ['the window is hidden', () => {
      vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
      document.dispatchEvent(new Event('visibilitychange'));
    }],
  ])('sends when %s', async (_name, drop) => {
    await launch();
    await drag();
    drop();
    await settle();
    expect(sent()).toBe(layout('three'));
  });

  it('sends anyway if the pointer never comes up', async () => {
    const { MAX_HOLD_MS } = await import('./library');
    await launch();
    await drag();
    await settle(MAX_HOLD_MS);
    expect(sent()).toBe(layout('three'));
  });

  it('sends on the next launch after closing mid-drag', async () => {
    await launch();
    await drag();
    expect(sent()).toBe(layout('cloud'));
    await launch();
    await settle();
    expect(sent()).toBe(layout('three'));
  });
});

describe('partial uploads', () => {
  it('send only what changed', async () => {
    // As the app writes them, so nothing differs after loading.
    const stored = (id: string) => ref(id, { kind: 'note', body: id, tags: [], userAdded: true });
    server.row = cloud([stored('u-a'), stored('u-b'), stored('u-c')]);
    await launch();
    edit('warm-up'); // the store may fill in fields on load, which the first write carries
    await settle();
    patches.length = 0;
    edit('moved');
    await settle();
    expect(patches).toEqual([expect.objectContaining({ fields: expect.objectContaining({ boards: layout('moved') }), upsert: [], remove: [] })]);
    const { refsInternal } = await import('../refs/store');
    refsInternal.add(ref('u-new') as never);
    await settle();
    expect(patches[1].upsert.map(r => r.id)).toEqual(['u-new']);
    expect(patches[1].fields).not.toHaveProperty('boards');
    expect(server.row!.snapshot.refs.map(r => r.id)).toEqual(['u-new', 'u-a', 'u-b', 'u-c']);
  });

  it.each(['noPatch', 'badMerge'] as const)('fall back to the whole library on %s', async (refusal) => {
    server[refusal] = true;
    await launch();
    edit('moved');
    await settle();
    expect(server.row!.snapshot.boards).toBe(layout('moved'));
    expect(localStorage.getItem(key('atelier.pending'))).toBeNull();
    edit('again');
    await settle();
    expect(server.row!.snapshot.boards).toBe(layout('again'));
    // A missing function is asked for once; a refused merge only costs that one edit.
    expect(rpcCalls).toBe(refusal === 'noPatch' ? 1 : 2);
  });

  it('stop at another device’s write', async () => {
    await launch();
    server.row = cloud([ref('u-theirs')], 'other-device');
    edit('mine');
    await settle();
    expect(server.row.revision).toBe('other-device');
    expect(report.mock.lastCall![0]).toContain('Another device');
  });
});
