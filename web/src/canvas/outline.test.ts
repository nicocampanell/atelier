import { describe, expect, it } from 'vitest';
import { connectedGroups, outlinePath } from './outline';
import type { TileBox } from './geometry';

const box = (id: string, x: number, y: number, w = 100, h = 100, kind: TileBox['kind'] = 'card'): TileBox => ({ id, x, y, w, h, kind });
const loops = (d: string) => d.split('Z').filter(Boolean);
const arcs = (d: string) => [...d.matchAll(/A([\d.]+) [\d.]+ 0 0 ([01])/g)].map((m) => ({ r: Number(m[1]), convex: m[2] === '1' }));
const count = (d: string) => ({ loops: loops(d).length, convex: arcs(d).filter((a) => a.convex).length, concave: arcs(d).filter((a) => !a.convex).length });

describe('connectedGroups', () => {
  it('joins docked, overlapping and legacy 28px neighbours, including text', () => {
    const groups = connectedGroups([box('c', 234, 0, 100, 100, 'text'), box('a', 0, 0), box('b', 106, 0), box('d', 300, 50), box('far', 900, 0)]);
    expect(groups.map((g) => [g.id, g.boxes.map((b) => b.id)])).toEqual([['a', ['a', 'b', 'c', 'd']], ['far', ['far']]]);
  });
  it('needs a gap of at most 29.5 and a real shared edge; ink never joins', () => {
    expect(connectedGroups([box('a', 0, 0), box('b', 130, 0)])).toHaveLength(2);
    expect(connectedGroups([box('a', 0, 0), box('b', 106, 81)])).toHaveLength(2);
    expect(connectedGroups([box('a', 0, 0), box('b', 106, 0, 100, 100, 'ink')])).toHaveLength(1);
  });
  it.each([0.5, 1, 2])('shares a Liquid layer only during nearby drags at zoom %s', zoom => {
    const at = (gap: number, moving?: string[]) => connectedGroups(
      [box('a', 0, 0), box('b', 100 + gap, 0), box('c', 800, 0)], new Set(moving), zoom);
    expect(at(28 + 20 / zoom, ['b']).map(g => g.liquid)).toEqual([true, false]);
    expect(at(28 + 25 / zoom, ['b']).every(g => !g.liquid)).toBe(true);
    expect(at(6, ['a', 'b']).every(g => !g.liquid)).toBe(true);
    expect(at(6).map(g => g.liquid)).toEqual([false, false]);
  });
  it('still joins cards far apart in x order or listed out of it', () => {
    // A wide banner reaches a card whose left edge is many cards to the right of its own.
    const row = Array.from({ length: 20 }, (_, i) => box(`n${i}`, i * 300, 500));
    const groups = connectedGroups([box('z', 5800, 106), ...row, box('banner', 0, 0, 6000, 100)]);
    expect(groups.find((g) => g.boxes.length > 1)?.boxes.map((b) => b.id)).toEqual(['banner', 'z']);
    expect(groups).toHaveLength(21);
    // Right to left, and farther than a docking gap but close enough to share a filter while dragged.
    expect(connectedGroups([box('b', 160, 0), box('a', 0, 0)], new Set(['b']), 0.1)).toMatchObject([{ id: 'a', liquid: true }]);
  });
});

describe('outlinePath', () => {
  it('draws one rounded rectangle 14px around a card', () => {
    expect(outlinePath([box('a', 0, 0)])).toBe(
      'M90 -14A24 24 0 0 1 114 10L114 90A24 24 0 0 1 90 114L10 114A24 24 0 0 1 -14 90L-14 10A24 24 0 0 1 10 -14Z',
    );
  });
  it.each([
    ['L', [box('a', 0, 0), box('b', 0, 106), box('c', 106, 106)], 5, 1],
    ['T', [box('a', 0, 0), box('b', 106, 0), box('c', 212, 0), box('d', 106, 106)], 6, 2],
    ['plus', [box('a', 106, 0), box('b', 0, 106), box('c', 106, 106), box('d', 212, 106), box('e', 106, 212)], 8, 4],
  ] as const)('traces an %s shape', (_, boxes, convex, concave) => {
    expect(count(outlinePath(boxes))).toEqual({ loops: 1, convex, concave });
  });
  it('limits the radius to half of a short step', () => {
    const d = outlinePath([box('a', 0, 0), box('b', 106, 20)]);
    expect(count(d)).toEqual({ loops: 1, convex: 6, concave: 2 });
    expect(arcs(d).filter((a) => a.r === 10)).toHaveLength(4);
  });
  it('flattens offsets under 4px', () => {
    for (const offset of [1, 3, 3.9]) {
      const d = outlinePath([box('a', 0, 0), box('b', 106, offset), box('c', 212, 0)]);
      expect(count(d)).toEqual({ loops: 1, convex: 4, concave: 0 });
    }
    expect(outlinePath([box('a', 0, 0), box('b', 106, 3)])).toContain('196 117L10 117');
    expect(count(outlinePath([box('a', 0, 0), box('b', 2, 106)]))).toEqual({ loops: 1, convex: 4, concave: 0 });
  });
  it('keeps an inner hole', () => {
    const ring = [0, 1, 2].flatMap((i) => [0, 1, 2].filter((j) => i !== 1 || j !== 1).map((j) => box(`${i}${j}`, i * 106, j * 106)));
    expect(count(outlinePath(ring))).toEqual({ loops: 2, convex: 4, concave: 4 });
  });
  it('unions overlapping cards', () => {
    expect(count(outlinePath([box('a', 0, 0), box('b', 50, 50)]))).toEqual({ loops: 1, convex: 6, concave: 2 });
  });
  it('closes the legacy 28px gap and the widest joined gap', () => {
    for (const gap of [28, 29.5]) {
      expect(count(outlinePath([box('a', 0, 0), box('b', 100 + gap, 0)]))).toEqual({ loops: 1, convex: 4, concave: 0 });
    }
  });
  it('ignores ink', () => {
    expect(outlinePath([box('a', 0, 0), box('i', 500, 0, 10, 10, 'ink')])).toBe(outlinePath([box('a', 0, 0)]));
    expect(outlinePath([])).toBe('');
  });
  it('handles 300 tiles quickly and without a blow-up', () => {
    // A jittered mosaic: many distinct edge coordinates.
    const mosaic = (n: number) => Array.from({ length: n }, (_, i) =>
      box(`${i}`, (i % 20) * 106 + (i * 7 % 13) / 2, Math.floor(i / 20) * 106 + (i * 11 % 17) / 2, 90 + i % 11, 90 + i % 9));
    const best = (run: () => unknown) => {
      for (let i = 0; i < 5; i++) run(); // warm-up
      return Math.min(...Array.from({ length: 15 }, () => {
        const start = performance.now();
        run();
        return performance.now() - start;
      }));
    };
    const small = mosaic(150), large = mosaic(300);
    // About 6ms and 1ms on a laptop; the bounds leave room for a loaded machine.
    for (const [run, limit] of [[outlinePath, 40], [connectedGroups, 20]] as const) {
      const at300 = best(() => run(large));
      expect(at300).toBeLessThan(limit);
      // Twice the tiles may cost up to 4x (pairs, grid cells); cubic would be 8x. The floor absorbs timer noise.
      expect(at300).toBeLessThan(6 * Math.max(best(() => run(small)), 0.5));
    }
  });
});
