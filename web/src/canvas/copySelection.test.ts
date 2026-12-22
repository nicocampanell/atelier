import { describe, expect, it } from 'vitest';
import { copySelectionText } from './copySelection';
import type { BoardItem, Reference } from '../types';

const item = (id: string, refId: string): BoardItem => ({ id, refId, x: 0, y: 0, w: 10, h: 10, z: 0 });
const ref: Reference = { id: 'r', kind: 'note', title: 'Idea', body: 'Details', source: 'Note', tags: ['type'], color: '#fff', w: 10, h: 10 };

describe('copySelectionText', () => {
  it('formats each selected reference and board, skipping missing references', () => {
    expect(copySelectionText([item('1', 'r'), { ...item('2', ''), boardId: 'b' }, item('3', 'missing')], (id) => id === 'r' ? ref : undefined, () => 'Mood')).toBe('Idea\nDetails\nTags: type\nSource: Note\n\nBoard: Mood');
  });
});

it('does not require tags or a title to copy text', () => {
  const untitled = { ...ref, title: '', tags: [] };
  expect(copySelectionText([item('1', 'r')], () => untitled, () => undefined)).toBe('note\nDetails\nSource: Note');
});
