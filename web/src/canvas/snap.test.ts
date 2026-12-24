import { describe, expect, it } from 'vitest';
import { resizeFromCorner, minResize } from '../state/board';
import { NO_LOCK, findContact, snapMove, snapResize, type Box } from './snap';

const target: Box = { x: 500, y: 20, w: 200, h: 100 };
const card: Box = { x: 0, y: 0, w: 100, h: 100 };

describe('snapMove', () => {
  it('snaps a nearby edge and nothing else (no grid)', () => {
    // right edge at 100 + 395 = 495 → 5px from target.x = 500
    const s = snapMove([card], 395, 0, [target], 1);
    expect(s.tx).toBe(400);
    expect(s.guides[0]).toMatchObject({ axis: 'x', at: 500 });
    const far = snapMove([card], 380, 0, [target], 1); // 20px away
    expect(far.tx).toBe(380);
    expect(far.lock).toEqual(NO_LOCK);
    expect(snapMove([card], 380, 3, [target], 1, far.lock).ty).toBe(3);
    expect(far.guides).toEqual([]);
  });

  it('converts screen-pixel thresholds by zoom', () => {
    // 5 world px away: 5 screen px at zoom 1 snaps, 10 screen px at zoom 2 does not
    expect(snapMove([card], 395, 0, [target], 1).tx).toBe(400);
    expect(snapMove([card], 395, 0, [target], 2).tx).toBe(395);
    // 2.5 world px is 5 screen px at zoom 2
    expect(snapMove([card], 397.5, 0, [target], 2).tx).toBe(400);
  });

  it('holds a lock until the release distance, then lets go', () => {
    let s = snapMove([card], 395, 0, [target], 1);
    expect(s.tx).toBe(400);
    s = snapMove([card], 408, 0, [target], 1, s.lock); // 8px past: inside release (10), still held
    expect(s.tx).toBe(400);
    s = snapMove([card], 412, 0, [target], 1, s.lock); // 12px past: released, follows the pointer exactly
    expect(s.tx).toBe(412);
    expect(s.lock.x).toBeNull();
    // 8px away and unlocked does not re-acquire (acquire is 6)
    expect(snapMove([card], 408, 0, [target], 1, s.lock).tx).toBe(408);
  });

  it('moves a multi-selection rigidly by its bounding box', () => {
    const a: Box = { x: 0, y: 0, w: 100, h: 100 };
    const b: Box = { x: 150, y: 30, w: 50, h: 50 };
    // group right edge is 200; +295 → 495, 5px from 500
    const s = snapMove([a, b], 295, 0, [target], 1);
    expect(s.tx).toBe(300);
    // one translation for the whole group: relative spacing is untouched by construction
    expect(b.x + s.tx - (a.x + s.tx)).toBe(150);
  });

  it('ignores tiles that are far away on the other axis', () => {
    const farTile: Box = { x: 500, y: 2000, w: 200, h: 100 };
    expect(snapMove([card], 395, 0, [farTile], 1).tx).toBe(395);
    const nearby = snapMove([card], 395, 0, [target], 1);
    expect(snapMove([card], 395, 700, [target], 1, nearby.lock).lock.x).toBeNull();
  });

  it('aligns padded frames without overlapping their gutters', () => {
    const s = snapMove([{...card, pad:14}], 368, 0, [{...target, pad:14}], 1);
    expect(s.tx).toBe(372);
    expect(s.guides[0]).toMatchObject({axis:'x', at:486});
  });

  it('snaps both axes independently and still allows overlap', () => {
    const t: Box = { x: 50, y: 50, w: 100, h: 100 };
    const s = snapMove([card], 52, 47, [t], 1); // left→left (50) and top→top (50): lands overlapping
    expect(s.tx).toBe(50);
    expect(s.ty).toBe(50);
    expect(s.guides).toHaveLength(2);
  });

  it('is a no-op with no targets', () => {
    expect(snapMove([card], 3, 4, [], 1)).toMatchObject({ tx: 3, ty: 4, guides: [] });
  });
});

describe('snapResize', () => {
  const o: Box = { x: 0, y: 0, w: 200, h: 100 };

  it('aligns the padded edge and preserves the content aspect ratio', () => {
    const raw = resizeFromCorner(o, 'br', 68, 34);
    const result = snapResize({...o, pad:14}, 'br', raw, 40, [{x:300,y:20,w:50,h:50,pad:14}], 1);
    expect(result.box).toEqual({x:0,y:0,w:272,h:136});
    expect(result.guides[0]).toMatchObject({axis:'x', at:286});
  });

  it('aligns the dragged corner edge, keeps aspect and the opposite corner fixed', () => {
    const raw = resizeFromCorner(o, 'br', 96, 48); // right edge ~ 296
    const t: Box = { x: 300, y: 300, w: 50, h: 50 };
    const s = snapResize(o, 'br', raw, 40, [t], 1);
    expect(s.box.x).toBe(0);
    expect(s.box.y).toBe(0);
    expect(s.box.x + s.box.w).toBeCloseTo(300, 6);
    expect(s.box.w / s.box.h).toBeCloseTo(2, 6);
    expect(s.guides[0]).toMatchObject({ axis: 'x', at: 300 });
  });

  it('keeps the bottom-right fixed when dragging the top-left', () => {
    const raw = resizeFromCorner(o, 'tl', 0, 0);
    const t: Box = { x: -300, y: -4, w: 60, h: 60 }; // bottom edge at 56; top-left edge candidates: y -4 and 56
    const s = snapResize(o, 'tl', resizeFromCorner(o, 'tl', -10, -5), 40, [t], 1);
    expect(s.box.x + s.box.w).toBeCloseTo(200, 6);
    expect(s.box.y + s.box.h).toBeCloseTo(100, 6);
    expect(s.box.y).toBeCloseTo(-4, 6);
    expect(raw).toEqual(o);
  });

  it('does nothing when no edge is near', () => {
    const raw = resizeFromCorner(o, 'br', 96, 48);
    const s = snapResize(o, 'br', raw, 40, [{ x: 400, y: 0, w: 50, h: 50 }], 1);
    expect(s.box).toEqual(raw);
    expect(s.lock).toBeNull();
  });

  it('holds then releases with hysteresis', () => {
    const t: Box = { x: 300, y: 100, w: 50, h: 50 };
    let s = snapResize(o, 'br', resizeFromCorner(o, 'br', 96, 48), 40, [t], 1);
    expect(s.box.x + s.box.w).toBeCloseTo(300, 6);
    s = snapResize(o, 'br', resizeFromCorner(o, 'br', 107, 53), 40, [t], 1, s.lock); // edge ~307: held
    expect(s.box.x + s.box.w).toBeCloseTo(300, 6);
    const rawFar = resizeFromCorner(o, 'br', 130, 65);
    s = snapResize(o, 'br', rawFar, 40, [t], 1, s.lock);
    expect(s.box).toEqual(rawFar);
    expect(s.lock).toBeNull();
  });

  it('never snaps below the minimum size, including ink', () => {
    const ink: Box = { x: 0, y: 0, w: 400, h: 20 };
    const min = minResize(ink, true); // 24 * 20/400 = 1.2
    const raw = resizeFromCorner(ink, 'br', -1000, 0, min);
    // a line that would shrink the drawing below its floor must be ignored
    const t: Box = { x: 20, y: 0, w: 1, h: 10 }; // vertical lines at 20 and 21 are both under the 24px floor
    const s = snapResize(ink, 'br', raw, min, [t], 1);
    expect(s.box.h).toBeGreaterThanOrEqual(min - 1e-9);
    expect(s.box).toEqual(raw);
    const small: Box = { x: 0, y: 0, w: 80, h: 80 };
    const rawSmall = resizeFromCorner(small, 'br', -45, -45, 40); // 40x40 floor
    const near: Box = { x: 36, y: 0, w: 1, h: 10 }; // lines at 36 and 37 would be under 40
    const r = snapResize(small, 'br', rawSmall, 40, [near], 1);
    expect(r.box).toEqual(rawSmall);
    expect(r.box.w).toBeGreaterThanOrEqual(40);
  });
});
