import { describe, expect, it } from 'vitest';
import type { TileBox } from './geometry';
import { pressSelection } from './outline';

const box = (id: string, x: number): TileBox => ({ id, x, y: 0, w: 100, h: 100, kind: 'card' } as TileBox);
// a and b are docked; c stands alone.
const boxes = [box('a', 0), box('b', 108), box('c', 600)];

describe('pressSelection', () => {
  it('takes the whole group on the first press', () => {
    expect(pressSelection(boxes, new Set(), 'a').sort()).toEqual(['a', 'b']);
    expect(pressSelection(boxes, new Set(['c']), 'b').sort()).toEqual(['a', 'b']);
  });
  it('takes one tile once the group is already entered', () => {
    expect(pressSelection(boxes, new Set(['a']), 'b')).toEqual(['b']);
  });
  it('takes a lone tile by itself', () => {
    expect(pressSelection(boxes, new Set(), 'c')).toEqual(['c']);
  });
});
