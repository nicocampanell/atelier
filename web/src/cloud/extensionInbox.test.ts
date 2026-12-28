import type { SupabaseClient } from '@supabase/supabase-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ blobs: new Map<string, Blob>(), meta: new Map<string, { id: string }>() }));
vi.mock('../refs/idb', () => {
  const put = (id: string, kind: string, blob: Blob) => db.blobs.set(`${id}:${kind}`, blob);
  return {
    configureBlobStore: () => {},
    blobStore: {
      put: async (id: string, kind: string, blob: Blob) => { put(id, kind, blob); return true; },
      get: async (id: string, kind: string) => db.blobs.get(`${id}:${kind}`),
      size: async (id: string, kind: string) => db.blobs.get(`${id}:${kind}`)?.size ?? 0,
      delete: async (id: string) => { db.blobs.delete(`${id}:orig`); db.blobs.delete(`${id}:thumb`); },
      deleteKind: async () => true,
      metaAll: async () => [...db.meta.values()],
      metaWrite: async (puts: { id: string }[], deletes: string[]) => {
        for (const row of puts) db.meta.set(row.id, row);
        for (const id of deletes) db.meta.delete(id);
        return true;
      },
      putCapture: async (record: { id: string }, original: Blob, thumb: Blob) => {
        db.meta.set(record.id, record);
        put(record.id, 'orig', original);
        put(record.id, 'thumb', thumb);
        return true;
      },
    },
  };
});
vi.mock('../refs/image', async (actual) => ({
  ...(await actual<typeof import('../refs/image')>()),
  processImage: async () => ({ original: new Blob(['resized']), thumb: new Blob(['thumb']), width: 1000, height: 500, color: '#112233', animated: false }),
}));
const auth = vi.hoisted(() => ({ client: null as unknown }));
vi.mock('../auth/supabase', () => ({ get supabase() { return auth.client; } }));

const uid = '12345678-1234-1234-1234-123456789abc';
const seenKey = `atelier.main.seen.v1.${uid}`;

type Row = Record<string, unknown>;
const server = { saves: [] as Row[], assets: [] as Row[], files: new Map<string, Blob>(), revision: null as string | null, userId: uid as string | null, offline: false };
const returned: string[] = [];
const download = vi.fn(async (path: string) => {
  const data = server.files.get(path);
  return data ? { data, error: null } : { data: null, error: new Error('missing') };
});
function table(name: string) {
  const filters: ((row: Row) => boolean)[] = [];
  let range: [number, number] = [0, 999];
  const result = () => {
    if (server.offline) return { data: null, error: new Error('offline') };
    if (name === 'desktop_library') return { data: server.revision ? [{ revision: server.revision }] : [], error: null };
    const rows = (name === 'save' ? server.saves : server.assets).filter((row) => filters.every((f) => f(row)));
    const page = rows.slice(range[0], range[1] + 1);
    if (name === 'save') returned.push(...page.map((row) => row.id as string));
    return { data: page, error: null };
  };
  let head = false;
  const query = {
    select: (_columns?: string, options?: { head?: boolean }) => { head = !!options?.head; return query; },
    order: () => query,
    eq: (column: string, value: unknown) => { if (name !== 'desktop_library') filters.push((r) => r[column] === value); return query; },
    is: (column: string, value: unknown) => { filters.push((r) => (r[column] ?? null) === value); return query; },
    gte: (column: string, value: string) => { filters.push((r) => Date.parse(r[column] as string) >= Date.parse(value)); return query; },
    in: (column: string, values: unknown[]) => { filters.push((r) => values.includes(r[column])); return query; },
    range: (from: number, to: number) => { range = [from, to]; return query; },
    maybeSingle: async () => { const r = result(); return { data: r.data?.[0] ?? null, error: r.error }; },
    then: (resolve: (value: unknown) => unknown) => {
      if (!head) return Promise.resolve(result()).then(resolve);
      const count = server.saves.filter((row) => filters.every((f) => f(row))).length;
      return Promise.resolve({ count, error: server.offline ? new Error('offline') : null }).then(resolve);
    },
  };
  return query;
}
const client = {
  auth: { getSession: async () => ({ data: { session: server.userId ? { user: { id: server.userId } } : null } }) },
  from: table,
  storage: { from: () => ({ download }) },
} as unknown as SupabaseClient;

const save = (id: string, over: Row = {}): Row =>
  ({ id, user_id: uid, kind: 'image', source_url: 'https://www.example.com/a.png', title: id, description: null, note: null, status: 'ready', tags: null, created_at: '2026-01-01T00:00:00Z', deleted_at: null, ...over });
function upload(saveId: string, type = 'image/png', body = 'original-bytes', row: Row = {}) {
  server.saves.push(save(saveId, row));
  const path = `${uid}/asset-${saveId}`;
  server.assets.push({ id: `asset-${saveId}`, user_id: uid, save_id: saveId, media_type: type, bytes: body.length, storage_path: path });
  server.files.set(path, new Blob([body]));
}

async function load() {
  vi.resetModules();
  const { setAccount } = await import('./account');
  setAccount(uid);
  const store = await import('../refs/store');
  await store.refsReady;
  return { ...store, ...(await import('./extensionInbox')) };
}
const refs = (m: Awaited<ReturnType<typeof load>>) => m.refsInternal.allUsers();

beforeEach(() => {
  db.blobs.clear();
  db.meta.clear();
  localStorage.clear();
  localStorage.setItem(seenKey, '[]');
  Object.assign(server, { saves: [], assets: [], files: new Map(), revision: null, userId: uid, offline: false });
  download.mockClear();
  auth.client = client;
  URL.createObjectURL = () => 'blob:x';
  URL.revokeObjectURL = () => {};
});
afterEach(() => vi.useRealTimers());

describe('extension inbox', () => {
  it('imports an image with its original bytes, ready for the canvas and cloud sync', async () => {
    upload('one');
    const m = await load();
    await m.syncExtensionInbox(client);
    expect(refs(m)).toMatchObject([{ id: 'u-ext-one', kind: 'image', title: 'one', status: 'ready', source: 'example.com', url: 'https://www.example.com/a.png', color: '#112233', w: 240, h: 120, userAdded: true }]);
    expect(refs(m)[0].serverId).toBeUndefined();
    expect(await db.blobs.get('u-ext-one:orig')!.text()).toBe('original-bytes');
    expect(db.blobs.get('u-ext-one:orig')!.type).toBe('image/png');
    expect(await db.blobs.get('u-ext-one:thumb')!.text()).toBe('thumb');
    expect(m.cloudRecords()).toMatchObject([{ id: 'u-ext-one', hasBlob: true }]);
    const { refsToAutoPlace } = await import('../state/boards');
    expect(refsToAutoPlace(refs(m), { boards: [], items: {}, lastOpenedId: null }, new Set())).toEqual(['u-ext-one']);
  });

  it('adds each save once, across overlapping runs and relaunches', async () => {
    upload('one');
    const first = await load();
    await Promise.all([first.syncExtensionInbox(client), first.syncExtensionInbox(client)]);
    await first._flushPersistForTests();
    const next = await load();
    await next.syncExtensionInbox(client);
    expect(refs(next)).toHaveLength(1);
    expect(download).toHaveBeenCalledTimes(1);
  });

  it('does not bring back an import that was removed', async () => {
    upload('one');
    const m = await load();
    await m.syncExtensionInbox(client);
    localStorage.setItem(seenKey, JSON.stringify(['u-ext-one']));
    m.refsInternal.purge('u-ext-one');
    await m.syncExtensionInbox(client);
    expect(refs(m)).toEqual([]);
  });

  it('imports text and page saves, waiting for a page still being processed', async () => {
    server.saves.push(
      save('text', { kind: 'note', source_url: null, note: 'Selected words', status: 'accepted' }),
      save('page', { kind: 'url', description: 'About', note: 'my thought' }),
      save('busy', { kind: 'url', status: 'processing', created_at: new Date().toISOString() }),
    );
    const m = await load();
    await m.syncExtensionInbox(client);
    expect(refs(m).map((r) => r.id).sort()).toEqual(['u-ext-page', 'u-ext-text']);
    expect(m.refsInternal.getAny('u-ext-text')).toMatchObject({ kind: 'note', body: 'Selected words' });
    expect(m.refsInternal.getAny('u-ext-page')).toMatchObject({ kind: 'link', body: 'About', thought: 'my thought', url: 'https://www.example.com/a.png' });
    server.saves[2].status = 'ready';
    await m.syncExtensionInbox(client);
    expect(refs(m)).toHaveLength(3);
  });

  it('keeps the original video', async () => {
    upload('clip', 'video/mp4', 'video-bytes', { kind: 'video' });
    const m = await load();
    await m.syncExtensionInbox(client);
    expect(m.cloudRecords()).toMatchObject([{ id: 'u-ext-clip', kind: 'video', status: 'ready', hasBlob: true }]);
    expect(await db.blobs.get('u-ext-clip:orig')!.text()).toBe('video-bytes');
  });

  it('skips deleted, foreign and unsupported saves', async () => {
    upload('gone', 'image/png', 'x', { deleted_at: '2026-01-02T00:00:00Z' });
    upload('theirs', 'image/png', 'x', { user_id: 'other' });
    upload('doc', 'application/pdf', 'x', { kind: 'file' });
    upload('path');
    server.assets.at(-1)!.storage_path = 'other/asset';
    const m = await load();
    await m.syncExtensionInbox(client);
    expect(refs(m)).toEqual([]);
    expect(download).not.toHaveBeenCalled();
  });

  it('retries a failed download without blocking the others', async () => {
    upload('bad', 'image/png', 'late', { created_at: '2026-01-01T00:00:00Z' });
    upload('good', 'image/png', 'ok', { created_at: '2026-01-02T00:00:00Z' });
    const file = server.files.get(`${uid}/asset-bad`)!;
    server.files.delete(`${uid}/asset-bad`);
    const m = await load();
    await expect(m.syncExtensionInbox(client)).rejects.toThrow('missing');
    expect(refs(m).map((r) => r.id)).toEqual(['u-ext-good']);
    server.files.set(`${uid}/asset-bad`, file);
    await m.syncExtensionInbox(client);
    expect(refs(m)).toHaveLength(2);
  });

  it('waits until the canvas can place imports', async () => {
    upload('one');
    localStorage.removeItem(seenKey);
    const m = await load();
    await m.syncExtensionInbox(client);
    expect(refs(m)).toEqual([]);
  });

  it('does not import over a library another device has changed', async () => {
    upload('one');
    server.revision = 'newer';
    localStorage.setItem(`atelier.revision.${uid}`, 'older');
    const m = await load();
    await m.syncExtensionInbox(client);
    expect(refs(m)).toEqual([]);
    localStorage.setItem(`atelier.revision.${uid}`, 'newer');
    await m.syncExtensionInbox(client);
    expect(refs(m)).toHaveLength(1);
  });

  it('polls until stopped, surviving offline spells', async () => {
    const m = await load();
    vi.useFakeTimers();
    server.offline = true;
    upload('one');
    const stop = m.startExtensionInbox();
    await vi.advanceTimersByTimeAsync(0);
    expect(refs(m)).toEqual([]);
    server.offline = false;
    await vi.advanceTimersByTimeAsync(m.INBOX_POLL_MS);
    expect(refs(m)).toHaveLength(1);
    stop();
    upload('two');
    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(m.INBOX_POLL_MS * 2);
    expect(refs(m)).toHaveLength(1);
  });

  it('after the first pass reads only new rows and the ones still waiting', async () => {
    const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();
    server.saves.push(
      save('old', { kind: 'note', note: 'a', created_at: at(0) }),
      save('late', { kind: 'note', note: 'b', created_at: at(30) }),
    );
    upload('unfinished', 'image/png', 'x', { created_at: at(1) });
    const asset = server.assets.pop()!;
    const m = await load();
    await m.syncExtensionInbox(client);
    expect(refs(m)).toHaveLength(2);
    returned.length = 0;
    // Another device adds a save, the slow upload gets its asset, and a save appears slightly in the past.
    server.assets.push(asset);
    server.saves.push(
      save('new', { kind: 'note', note: 'c', created_at: at(40) }),
      save('behind', { kind: 'note', note: 'd', created_at: at(27) }),
    );
    await m.syncExtensionInbox(client);
    expect(refs(m)).toHaveLength(5);
    expect(returned).not.toContain('old');
    server.saves = server.saves.filter((row) => row.id !== 'unfinished');
  });

  const note = (id: string, created_at: string, over: Row = {}) => save(id, { kind: 'note', note: id, created_at, ...over });
  const ids = (m: Awaited<ReturnType<typeof load>>) => refs(m).map((r) => r.id.slice('u-ext-'.length)).sort();

  it('sees at once a save that appears far behind the newest, or comes back from deletion', async () => {
    server.saves.push(note('first', '2026-01-02T00:00:00Z'), note('gone', '2025-06-01T00:00:00Z', { deleted_at: '2026-01-01T00:00:00Z' }));
    const m = await load();
    await m.syncExtensionInbox(client);
    server.saves.push(note('backdated', '2025-01-01T00:00:00Z'));
    await m.syncExtensionInbox(client);
    expect(ids(m)).toEqual(['backdated', 'first']);
    server.saves[1].deleted_at = null;
    await m.syncExtensionInbox(client);
    expect(ids(m)).toEqual(['backdated', 'first', 'gone']);
  });

  it('reads everything again after an hour, whichever way the clock moved', async () => {
    server.saves.push(note('first', '2026-01-02T00:00:00Z'), note('removed', '2025-01-01T00:00:00Z'));
    const m = await load();
    vi.useFakeTimers({ toFake: ['Date'] });
    await m.syncExtensionInbox(client);
    for (const shift of [m.FULL_PASS_MS, -3 * m.FULL_PASS_MS]) {
      returned.length = 0;
      await m.syncExtensionInbox(client);
      expect(returned).toEqual(['first']);
      vi.setSystemTime(Date.now() + shift);
      await m.syncExtensionInbox(client);
      expect(returned).toContain('removed');
    }
  });

  it('keeps the watermark when a pass fails, or stops during its last import', async () => {
    server.saves.push(note('first', '2026-01-01T00:00:00Z'));
    const m = await load();
    await m.syncExtensionInbox(client);
    upload('slow', 'image/png', 'x', { created_at: '2026-01-02T00:00:00Z' });
    server.offline = true;
    await expect(m.syncExtensionInbox(client)).rejects.toThrow('offline');
    server.offline = false;
    let stopped = false;
    download.mockImplementationOnce(async () => { stopped = true; return { data: new Blob(['x']), error: null }; });
    await m.syncExtensionInbox(client, () => stopped);
    expect(ids(m)).toEqual(['first']);
    server.saves.push(note('later', '2026-01-03T00:00:00Z'));
    await m.syncExtensionInbox(client);
    expect(ids(m)).toEqual(['first', 'later', 'slow']);
  });

  it('reads everything after a new start', async () => {
    server.saves.push(note('first', '2026-01-01T00:00:00Z'), note('newest', '2026-01-02T00:00:00Z'));
    const m = await load();
    await m.syncExtensionInbox(client);
    returned.length = 0;
    vi.useFakeTimers();
    const stop = m.startExtensionInbox();
    await vi.advanceTimersByTimeAsync(0);
    stop();
    expect(returned).toEqual(['first', 'newest']);
  });

  it('is safe to import before the account is opened', async () => {
    vi.resetModules();
    const store = vi.fn();
    vi.doMock('../refs/store', () => { store(); return {}; });
    vi.doMock('../state/boards', () => { store(); return {}; });
    await import('./extensionInbox');
    expect(store).not.toHaveBeenCalled();
    vi.doUnmock('../refs/store');
    vi.doUnmock('../state/boards');
  });
});
