import { describe, expect, it } from 'vitest';
import { OUTLINE_PAD, type TileBox } from './geometry';
import { bulgedOutline } from './outline';

const box = (id: string, x: number): TileBox => ({ id, x, y: 0, w: 200, h: 200, kind: 'card' });
/** How far the first card's outline reaches past its padded right edge, at height y. */
function reach(gap: number, y: number) {
  const a = box('a', 0);
  const d = bulgedOutline(a, [a, box('b', 200 + gap)]);
  const points = [...d.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]);
  const near = points.filter(([x, py]) => x > 100 && Math.abs(py - y) < 4);
  return Math.max(...near.map(([x]) => x)) - (200 + OUTLINE_PAD);
}

describe('bulgedOutline', () => {
  it('peaks at the middle of the facing edge and tapers away from it', () => {
    expect(reach(36, 100)).toBeGreaterThan(6);
    expect(reach(36, 60)).toBeLessThan(reach(36, 100) * 0.7);
    expect(reach(36, 30)).toBeLessThan(1);
  });
  it('grows as the neighbour closes in, and is flat out of range', () => {
    expect(reach(32, 100)).toBeGreaterThan(reach(44, 100));
    expect(reach(60, 100)).toBe(0);
  });
});
