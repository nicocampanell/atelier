import { expect, it } from 'vitest';
import type { TileBox } from './geometry';
import { connectedGroups } from './outline';
import { groupMinScale, prepareSelectionResize, selectionBounds } from './resizeSelection';

const members: TileBox[] = [
  { id: 'left', x: 0, y: 0, w: 100, h: 80, kind: 'card' },
  { id: 'right', x: 128, y: 0, w: 80, h: 80, kind: 'card' },
];

it('scales each card but keeps the connected gutter and opposite corner fixed', () => {
  const grown = prepareSelectionResize(members, 'br', 0.5)(90, 40);
  expect(grown).toEqual({
    left: { x: 0, y: 0, w: 150, h: 120 },
    right: { x: 178, y: 0, w: 120, h: 120 },
  });
  const fromTopLeft = prepareSelectionResize(members, 'tl', 0.5)(-90, -40);
  expect(fromTopLeft.right.x + fromTopLeft.right.w).toBe(208);
  expect(fromTopLeft.right.y + fromTopLeft.right.h).toBe(80);
  expect(fromTopLeft.right.x - fromTopLeft.left.x - fromTopLeft.left.w).toBe(28);
});

it('keeps distant tiles proportional and respects the smallest selected card', () => {
  const resize = prepareSelectionResize([members[0], { ...members[1], x: 200, y: 140 }], 'br', 0.5);
  const shrunk = resize(-1000, -1000);
  expect(shrunk.right).toEqual({ x: 100, y: 70, w: 40, h: 40 });
});

type M = TileBox;
const tile = (id: string, x: number, y: number, w = 120, h = 100): M => ({ id, x, y, w, h, kind: 'card' });
const corners = ['tl', 'tr', 'bl', 'br'] as const;
const pull = (corner: string, d: number) => [corner[1] === 'r' ? d : -d, corner[0] === 'b' ? d : -d] as const;

/** No two cards overlap, every member scales uniformly, and the corner opposite the grip stays put. */
function expectSound(members: M[], out: ReturnType<ReturnType<typeof prepareSelectionResize>>, corner: string) {
  const scale = out[members[0].id].w / members[0].w;
  const boxes = members.map((m) => out[m.id]);
  members.forEach((m, i) => {
    expect(boxes[i].w).toBeCloseTo(m.w * scale);
    expect(boxes[i].h).toBeCloseTo(m.h * scale);
  });
  boxes.forEach((a, i) => boxes.slice(i + 1).forEach((b) => {
    expect(Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 1e-6 && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 1e-6).toBe(false);
  }));
  const before = selectionBounds(members);
  const after = selectionBounds(members.map((m) => ({ ...m, ...out[m.id] })));
  expect(corner[1] === 'r' ? after.x : after.x + after.w).toBeCloseTo(corner[1] === 'r' ? before.x : before.x + before.w);
  expect(corner[0] === 'b' ? after.y : after.y + after.h).toBeCloseTo(corner[0] === 'b' ? before.y : before.y + before.h);
  return scale;
}

it.each(corners)('keeps an L aligned and its gutters fixed from the %s corner', (corner) => {
  const ell = [tile('a', 0, 0), tile('b', 148, 0), tile('c', 0, 128)];
  for (const d of [-60, 90]) {
    const out = prepareSelectionResize(ell, corner, 0.4)(...pull(corner, d));
    expectSound(ell, out, corner);
    expect(out.c.x).toBeCloseTo(out.a.x);
    expect(out.b.y).toBeCloseTo(out.a.y);
    expect(out.b.x - out.a.x - out.a.w).toBeCloseTo(28);
    expect(out.c.y - out.a.y - out.a.h).toBeCloseTo(28);
  }
});

it.each([
  ['2x2', [tile('a', 0, 0), tile('b', 148, 0), tile('c', 0, 128), tile('d', 148, 128)]],
  ['row', [tile('a', 0, 0), tile('b', 148, 0), tile('c', 296, 0)]],
])('keeps every gutter of a %s', (_, set) => {
  for (const corner of corners) {
    const out = prepareSelectionResize(set, corner, 0.4)(...pull(corner, -500));
    expect(expectSound(set, out, corner)).toBeCloseTo(0.4);
    expect(connectedGroups(set.map((m) => ({ ...m, ...out[m.id] })))[0].boxes).toHaveLength(set.length);
  }
});

it('scales a gutter spanned by a wide tile so edges stay aligned', () => {
  const set = [tile('a', 0, 0), tile('b', 148, 0), tile('wide', 0, 128, 268)];
  for (const corner of corners) {
    for (const d of [-80, 80]) {
      const out = prepareSelectionResize(set, corner, 0.4)(...pull(corner, d));
      const scale = expectSound(set, out, corner);
      expect(out.wide.x).toBeCloseTo(out.a.x);
      expect(out.wide.x + out.wide.w).toBeCloseTo(out.b.x + out.b.w);
      expect(out.b.x - out.a.x - out.a.w).toBeCloseTo(28 * scale);
      expect(out.wide.y - out.a.y - out.a.h).toBeCloseTo(28);
      // Both upper tiles stay grouped through the wide one.
      expect(connectedGroups(set.map((m) => ({ ...m, ...out[m.id] })))[0].boxes).toHaveLength(3);
    }
  }
});

it('shrinks a strip with a loose tile to 0.4 without overlap', () => {
  const set = [...[0, 1, 2, 3].map((n) => tile(`s${n}`, n * 148, 0)), tile('loose', 600, 40)];
  const under = [...set.slice(0, 4), tile('loose', 90, 200)];
  for (const corner of corners) {
    const out = prepareSelectionResize(set, corner, 0.4)(...pull(corner, -2000));
    expect(expectSound(set, out, corner)).toBeCloseTo(0.4);
    for (let n = 1; n < 4; n++) expect(out[`s${n}`].x - out[`s${n - 1}`].x - out[`s${n - 1}`].w).toBeCloseTo(28);
    expectSound(under, prepareSelectionResize(under, corner, 0.4)(...pull(corner, -2000)), corner);
  }
});

it('follows the pointer with the dragged corner despite fixed gutters', () => {
  const row = [tile('a', 0, 0), tile('b', 148, 0)];
  // Scalable extent is 240 by 100; this drag is exactly half as much again along that diagonal.
  const out = prepareSelectionResize(row, 'br', 0.4)(120, 50);
  expect(out.b.x + out.b.w).toBeCloseTo(268 + 120);
  expect(out.b.y + out.b.h).toBeCloseTo(100 + 50);
});

it('does not let text or already small members freeze the group', () => {
  const min = () => 40;
  expect(groupMinScale([tile('a', 0, 0, 400, 400), tile('b', 500, 0, 200, 160)], min)).toBeCloseTo(0.25);
  for (const side of [8, 19, 40, 41]) {
    expect(groupMinScale([tile('a', 0, 0, 200, 200), tile('text', 300, 0, 120, side)], min)).toBeLessThanOrEqual(0.5);
  }
  expect(groupMinScale([tile('text', 0, 0, 120, 10)], min)).toBeGreaterThan(0);
});

it.each(corners)('keeps a 6px dock gap and rewraps text under it from the %s corner', (corner) => {
  const stack: M[] = [tile('a', 0, 0), { ...tile('t', 0, 106, 120, 40), kind: 'text' }, tile('b', 0, 152)];
  // Unchanged font: a narrower box wraps taller.
  const textHeight = (_: string, w: number) => 4800 / w;
  const out = prepareSelectionResize(stack, corner, 0.4, textHeight)(...pull(corner, -40));
  expect(out.t.w).toBeCloseTo(out.a.w);
  expect(out.t.h).toBeCloseTo(4800 / out.t.w);
  expect(out.t.y - out.a.y - out.a.h).toBeCloseTo(6);
  expect(out.b.y - out.t.y - out.t.h).toBeCloseTo(6);
  if (corner[0] === 't') expect(out.b.y + out.b.h).toBeCloseTo(252);
  else expect(out.a.y).toBeCloseTo(0);
});
