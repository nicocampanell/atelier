import { afterEach, expect, it, vi } from 'vitest';
import { startIndex } from './desktopIndex';
import { filterReferences } from './SearchBar';
import { refsStore } from '../refs/store';
import { blobStore } from '../refs/idb';
import type { Reference } from '../types';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const ref = (patch: Partial<Reference>): Reference => ({
  id: 'u-noise', kind: 'note', title: '', source: 'Note', tags: ['added'], color: '#fff', w: 240, h: 160,
  status: 'ready', userAdded: true, ...patch,
});

async function indexed(item: Reference) {
  const embed = vi.fn(async (input: { op: string; text?: string; bytes?: Uint8Array }) => input.op === 'stale' ? [item.id] : []);
  vi.stubGlobal('atelierSearch', { embed, onRetryIndex: vi.fn() });
  vi.spyOn(refsStore, 'getSnapshot').mockReturnValue({ list: [item], byId: { [item.id]: item } });
  vi.spyOn(refsStore, 'subscribe').mockReturnValue(() => {});
  vi.spyOn(blobStore, 'get').mockResolvedValue(new Blob(['png']));
  startIndex();
  await vi.waitFor(() => expect(embed).toHaveBeenCalledWith(expect.objectContaining({ op: 'index' })));
  return embed.mock.calls.find(([input]) => input.op === 'index')![0];
}

it('indexes only meaningful content', async () => {
  expect((await indexed(ref({ title: 'Rectangle 28', source: 'Upload' }))).text).toBe('Rectangle 28');
});

it('keeps user tags, bodies, thoughts, urls and informative sources', async () => {
  const item = ref({ title: 'Selected text', body: 'note', thought: 'added', url: 'https://are.na/x', source: 'are.na', tags: ['added', 'upload'] });
  expect((await indexed(item)).text).toBe('note\nadded\nare.na\nhttps://are.na/x\nupload');
});

it('still sends the picture of an image with nothing to say', async () => {
  const sent = await indexed(ref({ kind: 'image', title: 'Untitled image', source: 'Upload' }));
  expect(sent.text).toBe('');
  expect(sent.bytes?.length).toBe(3);
});

it('does not keyword match automatic values', () => {
  const list = [
    ref({ id: 'a', title: 'Untitled image', source: 'Upload' }),
    ref({ id: 'b', title: 'hello world' }),
    ref({ id: 'c', title: 'Screenshot', source: 'Screenshot' }),
    ref({ id: 'd', title: 'Selected text', source: 'Selection' }),
  ];
  for (const query of ['upload', 'note', 'added', 'untitled', 'screenshot', 'selection']) {
    expect(filterReferences(query, [], list)).toEqual([]);
  }
  expect(filterReferences('hello', [], list).map((r) => r.id)).toEqual(['b']);
  expect(filterReferences('', ['added'], list)).toHaveLength(4);
});
