import { describe, expect, it } from 'vitest';
import { copySelectionText } from './copySelection';
import type { BoardItem, Reference } from '../types';

const item = (id: string, refId: string): BoardItem => ({ id, refId, x: 0, y: 0, w: 10, h: 10, z: 0 });
const HEADER = 'Atelier references. Fetch all with the atelier MCP tool get_references(ids):';
const ref = (over: Partial<Reference>): Reference => ({
  id: 'u-fbe4ceaf-a9be-42dd-8c65-37751aff70a8', kind: 'note', title: 'Note', body: 'I like these gradients\nand more',
  source: 'Note', tags: ['added'], color: '#fff', w: 10, h: 10, ...over,
});
const copy = (refs: Reference[], extra: BoardItem[] = []) =>
  copySelectionText([...refs.map((r, i) => item(String(i), r.id)), ...extra], (id) => refs.find((r) => r.id === id), () => 'Mood');

describe('copySelectionText', () => {
  it('puts one short line per item: id, kind, label', () => {
    const image = ref({ id: 'u-441c5ec7-0000-0000-0000-000000000000', kind: 'image', title: 'Rectangle 28', body: undefined, source: 'Upload' });
    expect(copy([ref({}), image], [{ ...item('b', ''), boardId: 'board-1' }])).toBe(
      [HEADER, 'u-fbe4ceaf note "I like these gradients"', 'u-441c5ec7 image "Rectangle 28"', 'board-1 board "Mood"'].join('\n'));
  });
  it('uses the server id when the reference has one, and lists a repeated reference once', () => {
    const saved = ref({ serverId: 'sv_123' });
    expect(copy([saved], [item('again', saved.id)])).toBe(`${HEADER}\nsv_123 note "I like these gradients"`);
  });
  it('copies nothing when there is nothing to reference', () => {
    expect(copySelectionText([item('1', 'missing')], () => undefined, () => undefined)).toBe('');
  });
});
