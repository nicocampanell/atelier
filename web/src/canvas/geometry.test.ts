import { describe, expect, it } from 'vitest';
import { DOCK_GAP, dragDock, settleDock, type DockHit, type TileBox } from './geometry';

const box = (id: string, x: number, y: number, w = 100, h = 100, kind: TileBox['kind'] = 'card'): TileBox => ({ id, x, y, w, h, kind });
const target = box('t', 0, 0, 200, 200);
/** A 100x100 tile whose left edge sits `gap` world px right of the target. */
const beside = (gap: number, y = 40) => [box('a', 200 + gap, y)];
const drag = (origin: TileBox[], zoom = 1, prev: DockHit | null = null, targets = [target], dx = 0, dy = 0) =>
  dragDock(origin, dx, dy, targets, zoom, prev);
const text = (_: string, w: number) => Math.ceil(2000 / w) * 20;
const settle = (moved: TileBox[], side: DockHit['side'], targets = [target], movingId = moved[0].id, heights = text) =>
  settleDock(moved, targets, { targetId: 't', movingId, side, distance: 0, held: false }, 40, heights);

describe('dragDock', () => {
  it('leaves a far away drag completely free', () => {
    expect(drag(beside(0), 1, null, [target], 900, 700)).toEqual({ dx: 900, dy: 700, hit: null });
  });

  it('recognizes a nearby target before the magnet engages', () => {
    expect(drag(beside(37)).hit).toBeNull();
    expect(drag(beside(25)).hit).toMatchObject({ targetId: 't', movingId: 'a', side: 'right', distance: 25, held: false });
  });

  it.each([0.5, 1, 2])('acquires, holds and releases the magnet on one axis at zoom %s', (zoom) => {
    const at = (screen: number) => beside(DOCK_GAP + screen / zoom);
    const free = drag(at(11), zoom);
    expect(free.hit!.held).toBe(false);
    expect(free.dx).toBe(0);

    const got = drag(at(9), zoom, null, [target], 0, 13);
    expect(got.hit).toMatchObject({ held: true, distance: DOCK_GAP * zoom });
    expect(got.dx).toBeCloseTo(-9 / zoom);
    expect(got.dy).toBe(13);

    expect(drag(at(15), zoom, got.hit).hit!.held).toBe(true);
    expect(drag(at(15), zoom).hit!.held).toBe(false);
    const released = drag(at(17), zoom, got.hit);
    expect(released.hit!.held).toBe(false);
    expect(released.dx).toBe(0);
  });

  it('docks while overlapping, within 60 screen px and 45% of the depth', () => {
    const over = drag(beside(-30));
    expect(over.hit).toMatchObject({ side: 'right', distance: -30, held: false });
    expect(drag(beside(-46)).hit).toBeNull();
    expect(drag([box('a', 130, 40, 300, 100)]).hit).toBeNull();
  });

  it('needs 30% of the smaller span to be shared', () => {
    expect(drag(beside(10, 171)).hit).toBeNull();
    expect(drag(beside(10, 169)).hit).not.toBeNull();
  });

  it.each([
    ['right', box('a', 210, 40), { dx: -4, dy: 0 }],
    ['left', box('a', -110, 40), { dx: 4, dy: 0 }],
    ['bottom', box('a', 40, 210), { dx: 0, dy: -4 }],
    ['top', box('a', 40, -110), { dx: 0, dy: 4 }],
  ] as const)('docks to the %s side', (side, tile, delta) => {
    const result = drag([tile]);
    expect(result).toMatchObject({ ...delta, hit: { side, held: true } });
  });

  it('keeps the current target until another beats it by 8px', () => {
    const other = box('u', 330, 0, 200, 200);
    const targets = [target, other];
    const first = drag(beside(12), 1, null, targets);
    expect(first.hit!.targetId).toBe('t');
    // t scores 12, u scores 6
    expect(drag(beside(18), 1, first.hit, targets).hit!.targetId).toBe('t');
    expect(drag(beside(18), 1, null, targets).hit!.targetId).toBe('u');
    // t scores 15, u scores 3
    expect(drag(beside(21), 1, first.hit, targets).hit!.targetId).toBe('u');
  });

  it('ignores ink on both ends', () => {
    expect(drag(beside(8), 1, null, [{ ...target, kind: 'ink' }]).hit).toBeNull();
    expect(drag([{ ...beside(8)[0], kind: 'ink' }]).hit).toBeNull();
  });

  it('picks the selected member that faces the target', () => {
    const selection = [box('far', 316, 40), box('near', 210, 40)];
    expect(drag(selection).hit!.movingId).toBe('near');
  });
});

describe('settleDock', () => {
  it('scales a stacked card to the same width and aligns it', () => {
    expect(settle([box('a', 30, 220, 100, 50)], 'bottom')).toEqual({ a: { x: 0, y: 206, w: 200, h: 100 } });
    expect(settle([box('a', 30, -90, 400, 100)], 'top')).toEqual({ a: { x: 0, y: -56, w: 200, h: 50 } });
  });

  it('scales a side by side card to the same height', () => {
    expect(settle([box('a', 230, 40)], 'right')).toEqual({ a: { x: 206, y: 0, w: 200, h: 200 } });
    expect(settle([box('a', -130, 40)], 'left')).toEqual({ a: { x: -206, y: 0, w: 200, h: 200 } });
  });

  it('docks without resizing when the scale is clamped out', () => {
    // 200/40 = 5x
    expect(settle([box('a', 210, 150, 40, 40)], 'right').a).toEqual({ x: 206, y: 160, w: 40, h: 40 });
    // 40px minimum: 100x45 would become 50x22
    const small = box('t', 0, 0, 50, 50);
    expect(settle([box('a', 10, 60, 100, 45)], 'bottom', [small]).a).toEqual({ x: 0, y: 56, w: 100, h: 45 });
  });

  it('rewraps stacked text at the target width without scaling', () => {
    expect(settle([box('a', 30, 220, 100, 400, 'text')], 'bottom').a).toEqual({ x: 0, y: 206, w: 200, h: 200 });
    expect(settle([box('a', 30, -90, 400, 100, 'text')], 'top').a).toEqual({ x: 0, y: -206, w: 200, h: 200 });
  });

  it('keeps side by side text size and aligns only within 24px', () => {
    expect(settle([box('a', 230, 20, 100, 60, 'text')], 'right').a).toEqual({ x: 206, y: 0, w: 100, h: 60 });
    expect(settle([box('a', 230, 40, 100, 60, 'text')], 'right').a).toEqual({ x: 206, y: 40, w: 100, h: 60 });
    expect(settle([box('a', 230, 80, 100, 60, 'text')], 'right').a).toEqual({ x: 206, y: 70, w: 100, h: 60 });
  });

  it('scales a selection about the fitted member and keeps the 6px gaps', () => {
    // row of two cards, one card under them
    const moved = [box('a', 30, 220), box('b', 136, 220, 50, 100), box('c', 30, 326, 100, 50)];
    const out = settle(moved, 'bottom');
    expect(out.a).toEqual({ x: 0, y: 206, w: 200, h: 200 });
    expect(out.b).toEqual({ x: 206, y: 206, w: 100, h: 200 });
    expect(out.c).toEqual({ x: 0, y: 412, w: 200, h: 100 });
  });

  it('rewraps selected text at its scaled width and keeps the stack gaps', () => {
    const moved = [box('a', 30, 220), box('note', 30, 326, 100, 400, 'text'), box('z', 30, 732, 100, 100)];
    const out = settle(moved, 'bottom');
    expect(out.note).toEqual({ x: 0, y: 412, w: 200, h: 200 });
    expect(out.z).toEqual({ x: 0, y: 618, w: 200, h: 200 });
  });

  it('falls back to no resize, then to the released position, on collision', () => {
    expect(settle([box('a', 230, 40)], 'right', [target, box('u', 320, 0)]).a).toEqual({ x: 206, y: 50, w: 100, h: 100 });
    // Even moving it to the gap would cover another neighbour: stay put.
    expect(settle([box('a', 40, 210)], 'bottom', [target, box('v', 142, 200, 100, 30)]).a).toEqual({ x: 40, y: 210, w: 100, h: 100 });
  });

  it('allows an overlap that was already there at release', () => {
    const out = settle([box('a', 230, 40)], 'right', [target, box('u', 260, 60, 20, 20)]);
    expect(out.a.w).toBe(200);
  });

  it('ignores ink when checking collisions', () => {
    const out = settle([box('a', 230, 40)], 'right', [target, box('u', 320, 0, 100, 100, 'ink')]);
    expect(out.a.w).toBe(200);
  });
});
