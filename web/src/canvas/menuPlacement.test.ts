import { expect, it } from 'vitest';
import { chooseMenuSide, menuRect } from './menuPlacement';

const frame = { w: 1000, h: 800 };
const menu = { w: 200, h: 40 };
const selection = { x: 400, y: 300, w: 200, h: 100 };
const above = { x: 400, y: 200, w: 200, h: 90 };
const below = { x: 400, y: 410, w: 200, h: 90 };
const right = { x: 610, y: 300, w: 200, h: 100 };
const left = { x: 190, y: 300, w: 200, h: 100 };

it.each([
  [[], 'above'],
  [[above], 'below'],
  [[above, below], 'right'],
  [[above, below, right], 'left'],
  [[above, below, right, left], 'above'],
] as const)('takes the first clear side (%#)', (tiles, side) => {
  expect(chooseMenuSide(selection, menu, frame, tiles)).toBe(side);
});

it('skips a side without room and never covers the selection', () => {
  const high = { ...selection, y: 20 };
  expect(chooseMenuSide(high, menu, frame, [])).toBe('below');
  const at = menuRect('below', high, menu, frame);
  expect(at.y).toBeGreaterThanOrEqual(high.y + high.h);
});

it('falls back to above when the selection fills the frame', () => {
  expect(chooseMenuSide({ x: 0, y: 0, w: 1000, h: 800 }, menu, frame, [])).toBe('above');
});
