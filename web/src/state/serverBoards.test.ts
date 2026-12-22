import { afterEach, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { MAIN_ID, type BoardsStore } from './contracts';

vi.mock('../refs/backend', () => ({ useBackendStatus: () => 'connected', refreshServerSaves: async () => {} }));
vi.mock('../api/client', () => ({
  ApiClientError: class extends Error { status = 0; },
  createProject: vi.fn(async (name: string) => ({ id: 'remote-1', name, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() })),
  listProjects: vi.fn(async () => ({ projects: [] })),
  getProjectBoard: vi.fn(async () => ({ id: 'remote-1', items: [], camera: { x: 0, y: 0, zoom: 1 } })),
  putProjectBoard: vi.fn(async (board) => board),
  renameProject: vi.fn(async () => ({})),
  deleteProject: vi.fn(async () => ({ id: 'remote-1' })),
}));
import * as api from '../api/client';
import { MAIN_SEEN_KEY, useBoards } from './boards';
import { _resetForTests, refsInternal, refsReady } from '../refs/store';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); localStorage.clear(); });

it('creates a connected project, then renames and deletes its server project', async () => {
  vi.useFakeTimers();
  let store!: BoardsStore;
  function Probe() { store = useBoards(); return null; }
  const root = createRoot(document.createElement('div'));
  await act(async () => { root.render(createElement(Probe)); });
  let id = '';
  await act(async () => { id = store.create('Trip'); await Promise.resolve(); await Promise.resolve(); });
  expect(api.createProject).toHaveBeenCalledWith('Trip');
  expect(store.boards.find((b) => b.id === id)?.serverId).toBe('remote-1');
  await act(async () => { store.rename(id, 'New name'); await vi.advanceTimersByTimeAsync(600); });
  expect(api.renameProject).toHaveBeenCalledWith('remote-1', 'New name');
  await act(async () => { store.remove(id); await vi.advanceTimersByTimeAsync(600); });
  expect(api.deleteProject).toHaveBeenCalledWith('remote-1');
  act(() => root.unmount());
});

it('saves the destination board of a move, so the next refresh does not drop what moved in', async () => {
  vi.useFakeTimers();
  vi.mocked(api.listProjects).mockResolvedValueOnce({ projects: [{ id: 'remote-1', name: 'Saved', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }] });
  let store!: BoardsStore;
  function Probe() { store = useBoards(); return null; }
  const root = createRoot(document.createElement('div'));
  await act(async () => { root.render(createElement(Probe)); await vi.advanceTimersByTimeAsync(0); });
  expect(store.boards.some((b) => b.id === 'remote-1')).toBe(true);
  await act(async () => { store.moveItems(MAIN_ID, [], 'remote-1'); await vi.advanceTimersByTimeAsync(600); });
  expect(api.putProjectBoard).toHaveBeenCalledWith(expect.objectContaining({ id: 'remote-1' }));
  act(() => root.unmount());
});

it('fits a server project with the untouched default camera on first open', async () => {
  vi.mocked(api.listProjects).mockResolvedValueOnce({ projects: [{ id: 'remote-1', name: 'Saved', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }] });
  let store!: BoardsStore;
  function Probe() { store = useBoards(); return null; }
  const root = createRoot(document.createElement('div'));
  await act(async () => { root.render(createElement(Probe)); await Promise.resolve(); await Promise.resolve(); });
  expect(store.boards.find((b) => b.id === 'remote-1')?.camera).toBeNull();
  act(() => root.unmount());
});

const timestamp = '2026-12-11T12:00:00Z';
const project = (id: string) => ({ id, name: id, createdAt: timestamp, updatedAt: timestamp });
const emptyBoard = (id: string): api.ServerBoard => ({ id, camera: { x: 0, y: 0, zoom: 1 }, items: [] });
const withSave = (id: string): api.ServerBoard => ({
  ...emptyBoard(id),
  items: [{ id: 'card-1', type: 'save', saveId: 'save-1', text: null, x: 10, y: 20, w: 150, h: 90, z: 2 }],
});
const addRef = (id: string, serverId?: string) => refsInternal.add({
  id, serverId, kind: 'note', title: id, source: 'Test', tags: [], color: '#000', w: 150, h: 90, status: 'ready',
});

async function withBoards(check: (read: () => BoardsStore) => Promise<void>) {
  await refsReady;
  vi.useFakeTimers();
  localStorage.setItem(MAIN_SEEN_KEY, '[]');
  let store!: BoardsStore;
  function Probe() { store = useBoards(); return null; }
  const root = createRoot(document.createElement('div'));
  try {
    await act(async () => root.render(createElement(Probe)));
    await check(() => store);
  } finally {
    act(() => root.unmount());
    await _resetForTests();
  }
}

it('updates a ready project and keeps polling it while another project is still loading', async () => {
  let finishBoard!: (board: api.ServerBoard) => void;
  const unrelated = new Promise<api.ServerBoard>((resolve) => { finishBoard = resolve; });
  vi.mocked(api.listProjects).mockResolvedValue({ projects: [project('target'), project('unrelated')] });
  const getBoard = vi.mocked(api.getProjectBoard);
  getBoard.mockImplementation((id) => id === 'target' ? Promise.resolve(withSave(id)) : unrelated);
  await refsReady;
  addRef('u-capture', 'save-1');
  try {
    await withBoards(async (read) => {
      expect(read().itemsOf('target')).toHaveLength(1);
      await act(async () => vi.advanceTimersByTimeAsync(5000));
      expect(getBoard.mock.calls.filter(([id]) => id === 'target')).toHaveLength(2);
      expect(getBoard.mock.calls.filter(([id]) => id === 'unrelated')).toHaveLength(1);
    });
  } finally {
    finishBoard(emptyBoard('unrelated'));
    vi.mocked(api.listProjects).mockResolvedValue({ projects: [] });
    vi.mocked(api.getProjectBoard).mockImplementation(async (id) => emptyBoard(id));
  }
});

it('places local refs after a refresh fails while holding imports until project membership is known', async () => {
  vi.mocked(api.listProjects).mockResolvedValueOnce({ projects: [project('target')] })
    .mockResolvedValueOnce({ projects: [project('target')] });
  vi.mocked(api.getProjectBoard).mockRejectedValueOnce(new Error('Failed board request'))
    .mockResolvedValueOnce(withSave('target'));
  await withBoards(async (read) => {
    await act(async () => {
      addRef('u-local');
      addRef('u-server-save-1', 'save-1');
      addRef('u-server-save-2', 'save-2');
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(read().itemsOf(MAIN_ID).map((item) => item.refId)).toEqual(['u-local']);
    await act(async () => vi.advanceTimersByTimeAsync(5000));
    expect(read().itemsOf(MAIN_ID).map((item) => item.refId).sort()).toEqual(['u-local', 'u-server-save-2']);
    expect(read().itemsOf('target').map((item) => item.refId)).toEqual(['u-server-save-1']);
  });
});

it('resolves a hosted card when its reference arrives without another board fetch', async () => {
  vi.mocked(api.listProjects).mockResolvedValueOnce({ projects: [project('target')] });
  vi.mocked(api.getProjectBoard).mockResolvedValueOnce(withSave('target'));
  await withBoards(async (read) => {
    expect(read().itemsOf('target')).toEqual([]);
    await act(async () => {
      addRef('u-linked-reference', 'save-1');
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(read().itemsOf('target')).toEqual([{ id: 'card-1', refId: 'u-linked-reference', x: 10, y: 20, w: 150, h: 90, z: 2 }]);
    expect(read().itemsOf(MAIN_ID)).toEqual([]);
    expect(api.getProjectBoard).toHaveBeenCalledTimes(1);
  });
});

const strokes = { color: 'ink', size: 8, style: 'rough' as const, strokes: [[5, 5, 40, 30]] };
const inkText = JSON.stringify({ v: 1, w: 50, h: 40, ...strokes });
const withInk = (id: string): api.ServerBoard => ({
  ...emptyBoard(id),
  items: [{ id: 'draw-1', type: 'ink', saveId: null, text: inkText, x: 10, y: 20, w: 50, h: 40, z: 1 }],
});

it('shows a drawing made on another device, and drops it when that device deletes it', async () => {
  await refsReady;
  vi.mocked(api.listProjects).mockResolvedValue({ projects: [project('target')] });
  const getBoard = vi.mocked(api.getProjectBoard);
  getBoard.mockImplementation(async (id) => withInk(id));
  try {
    await withBoards(async (read) => {
      expect(read().itemsOf('target')).toMatchObject([{ id: 'draw-1', refId: 'u-ink-draw-1' }]);
      expect(refsInternal.getAny('u-ink-draw-1')).toMatchObject({ ink: strokes, sync: 'synced' });
      expect(read().itemsOf(MAIN_ID)).toHaveLength(0);
      getBoard.mockImplementation(async (id) => emptyBoard(id));
      await act(async () => vi.advanceTimersByTimeAsync(5000));
      expect(read().itemsOf('target')).toHaveLength(0);
      expect(api.putProjectBoard).not.toHaveBeenCalled();
    });
  } finally {
    vi.mocked(api.listProjects).mockResolvedValue({ projects: [] });
    getBoard.mockImplementation(async (id) => emptyBoard(id));
  }
});

it('keeps a drawing made offline and uploads it once connected', async () => {
  await refsReady;
  vi.mocked(api.listProjects).mockResolvedValue({ projects: [project('target')] });
  refsInternal.add({ id: 'u-ink-mine', kind: 'note', title: 'Drawing', source: 'Drawing', tags: [], color: '#e9e6e0', ink: strokes, w: 50, h: 40, status: 'ready', sync: 'local' });
  localStorage.setItem('atelier.boards.v1', JSON.stringify({
    version: 1, lastOpenedId: null,
    boards: [{ id: 'target', name: 'target', x: 0, y: 0, camera: null, createdAt: 1, updatedAt: 1 }],
    items: { target: [{ id: 'mine', refId: 'u-ink-mine', x: 1, y: 2, w: 50, h: 40, z: 1 }] },
  }));
  try {
    await withBoards(async (read) => {
      expect(read().itemsOf('target').map((i) => i.id)).toEqual(['mine']);
      await act(async () => vi.advanceTimersByTimeAsync(1000));
      expect(api.putProjectBoard).toHaveBeenCalledWith(expect.objectContaining({
        items: [expect.objectContaining({ id: 'mine', type: 'ink', saveId: null, text: inkText })],
      }));
      expect(refsInternal.getAny('u-ink-mine')?.sync).toBe('synced');
    });
  } finally {
    vi.mocked(api.listProjects).mockResolvedValue({ projects: [] });
  }
});
