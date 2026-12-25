import { expect, it } from 'vitest';
import { cornerArcs } from './cornerArcs';

const numbers = (d: string) => d.match(/-?[\d.]+/g)!.map(Number);

it('sits 7 screen px outside the card at any zoom, concentric with its corner', () => {
  expect(cornerArcs({ x: 0, y: 0, w: 200, h: 100 }, 1, 14)).toMatch(/^M-7 18v-4A21 21 0 0 1 14 -7h4/);
  expect(cornerArcs({ x: 0, y: 0, w: 200, h: 100 }, 2, 14)).toMatch(/^M-3.5 16v-2A17.5 17.5 0 0 1 14 -3.5h2/);
});

it('shrinks on a short box so the arcs never touch', () => {
  const [, start] = numbers(cornerArcs({ x: 0, y: 0, w: 200, h: 20 }, 1, 14));
  // Left side runs from y=-7 to 27: the top arc must end above the middle with room for both caps.
  expect(start).toBeLessThanOrEqual(10 - 2.5);
});
