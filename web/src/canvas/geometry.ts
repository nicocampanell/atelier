/**
 * Canvas docking: pure geometry. Boxes are card boxes in world px (no pad). Thresholds marked "screen" are
 * converted with the zoom (screen = world * zoom).
 */

export interface TileBox { id: string; x: number; y: number; w: number; h: number; folder?: boolean; kind: 'card' | 'text' | 'ink' }
/** Side of the TARGET the dragged tile docks to. */
export type Side = 'left' | 'right' | 'top' | 'bottom';
export interface DockHit { targetId: string; movingId: string; side: Side; distance: number /* signed screen px, card edge to card edge */; held: boolean }
export const DOCK_GAP = 6, OUTLINE_PAD = 14, OUTLINE_RADIUS = 24;

type Rect = { x: number; y: number; w: number; h: number };
type Axis = 'x' | 'y';

// screen px
const APART = 36, OVERLAPPING = 60, ACQUIRE = 10, RELEASE = 16, HYSTERESIS = 8;
// ratios
const MAX_DEPTH = 0.45, MIN_SHARED = 0.3;
const MIN_SCALE = 0.3, MAX_SCALE = 3.5;
/** World px: text docked side by side aligns to the target's top/centre/bottom within this. */
const TEXT_ALIGN = 24;
/** World px: a gap between selected members up to this is a dock gap and does not scale. */
const DOCKED_GAP = 29.5;

const SIDES: readonly Side[] = ['left', 'right', 'top', 'bottom'];
const sizeOf = { x: 'w', y: 'h' } as const;
const axisOf = (side: Side): Axis => (side === 'left' || side === 'right' ? 'x' : 'y');
const across = (axis: Axis): Axis => (axis === 'x' ? 'y' : 'x');
/** +1 when the dragged tile sits after the target on the docking axis. */
const signOf = (side: Side) => (side === 'right' || side === 'bottom' ? 1 : -1);

const shared = (a: Rect, b: Rect, axis: Axis) =>
  Math.min(a[axis] + a[sizeOf[axis]], b[axis] + b[sizeOf[axis]]) - Math.max(a[axis], b[axis]);

/** World distance between the facing edges; negative when they overlap. */
function separation(m: Rect, t: Rect, side: Side): number {
  const axis = axisOf(side);
  return signOf(side) > 0 ? m[axis] - (t[axis] + t[sizeOf[axis]]) : t[axis] - (m[axis] + m[sizeOf[axis]]);
}

/** Position on the docking axis that leaves exactly DOCK_GAP. */
function docked(size: number, t: Rect, side: Side): number {
  const axis = axisOf(side);
  return signOf(side) > 0 ? t[axis] + t[sizeOf[axis]] + DOCK_GAP : t[axis] - DOCK_GAP - size;
}

interface Candidate { m: TileBox; t: TileBox; side: Side; gap: number; score: number; overlap: number }

/** A member is shielded when another selected member sits between it and the target. */
function shielded(m: TileBox, members: TileBox[], t: TileBox, side: Side): boolean {
  const cross = across(axisOf(side));
  const own = separation(m, t, side);
  return members.some((n) => n !== m && separation(n, t, side) < own && shared(n, t, cross) > 0 && shared(n, m, cross) > 0);
}

export function dragDock(
  origin: TileBox[], rawDx: number, rawDy: number, targets: TileBox[], zoom: number, prev: DockHit | null,
): { dx: number; dy: number; hit: DockHit | null } {
  const dragged = new Set(origin.map((b) => b.id));
  const members = origin.filter((b) => b.kind !== 'ink').map((b) => ({ ...b, x: b.x + rawDx, y: b.y + rawDy }));
  const same = (c: Candidate) => c.t.id === prev?.targetId && c.m.id === prev.movingId && c.side === prev.side;
  let best: Candidate | null = null;
  let current: Candidate | null = null;

  for (const t of targets) {
    if (t.kind === 'ink' || dragged.has(t.id)) continue;
    for (const m of members) {
      for (const side of SIDES) {
        const axis = axisOf(side);
        const size = sizeOf[axis];
        const cross = across(axis);
        const gap = separation(m, t, side);
        const distance = gap * zoom;
        if (distance > APART || distance < -OVERLAPPING || -gap > MAX_DEPTH * Math.min(m[size], t[size])) continue;
        const overlap = shared(m, t, cross);
        if (overlap <= 0 || overlap < MIN_SHARED * Math.min(m[sizeOf[cross]], t[sizeOf[cross]])) continue;
        if (members.length > 1 && shielded(m, members, t, side)) continue;
        const c: Candidate = { m, t, side, gap, overlap, score: Math.abs(gap - DOCK_GAP) * zoom };
        if (same(c)) current = c;
        if (!best || c.score < best.score - 1e-6 || (c.score < best.score + 1e-6 && c.overlap > best.overlap)) best = c;
      }
    }
  }
  if (current && best && current.score - best.score <= HYSTERESIS) best = current;
  if (!best) return { dx: rawDx, dy: rawDy, hit: null };

  const { m, t, side } = best;
  const axis = axisOf(side);
  const held = best.score <= (same(best) && prev?.held ? RELEASE : ACQUIRE) + 1e-6;
  const pull = held ? docked(m[sizeOf[axis]], t, side) - m[axis] : 0;
  const distance = (held ? DOCK_GAP : best.gap) * zoom;
  return {
    dx: axis === 'x' ? rawDx + pull : rawDx,
    dy: axis === 'y' ? rawDy + pull : rawDy,
    hit: { targetId: t.id, movingId: m.id, side, distance, held },
  };
}

/**
 * Maps one axis of the selection under a resize: cards scale by `s`, gaps between docked members keep their
 * length, and a stretch covered only by text follows the text's new height (`fixed`).
 */
function axisMap(members: TileBox[], axis: Axis, s: number, fixed: Map<string, number>): (v: number) => number {
  const size = sizeOf[axis];
  const cross = across(axis);
  const cuts = [...new Set(members.flatMap((b) => [b[axis], b[axis] + b[size]]))].sort((a, b) => a - b);
  const gaps: [number, number][] = [];
  for (const a of members) {
    for (const b of members) {
      const from = a[axis] + a[size];
      const gap = b[axis] - from;
      if (gap > 0 && gap <= DOCKED_GAP && shared(a, b, cross) > 0) gaps.push([from, b[axis]]);
    }
  }
  const out = [0];
  for (let i = 1; i < cuts.length; i++) {
    const from = cuts[i - 1], to = cuts[i];
    const covering = members.filter((b) => b[axis] <= from && b[axis] + b[size] >= to);
    let slope = s;
    if (!covering.length) {
      if (gaps.some(([a, b]) => a <= from && b >= to)) slope = 1;
    } else if (covering.every((b) => fixed.has(b.id))) {
      slope = Math.max(...covering.map((b) => fixed.get(b.id)! / b[size]));
    }
    out.push(out[i - 1] + (to - from) * slope);
  }
  return (v) => out[cuts.indexOf(v)];
}

/** Every member resized by `s` around the fitted one, which lands on `at`. */
function fit(
  moved: TileBox[], m: TileBox, at: Rect, s: number, textHeight: (id: string, w: number) => number,
): TileBox[] {
  const sized = new Map(moved.map((b) => {
    if (b.id === m.id) return [b.id, { w: at.w, h: at.h }];
    const w = b.w * s;
    return [b.id, { w, h: b.kind === 'text' ? textHeight(b.id, w) : b.h * s }];
  }));
  const heights = new Map(moved.filter((b) => b.kind === 'text').map((b) => [b.id, sized.get(b.id)!.h]));
  const layout = moved.filter((b) => b.kind !== 'ink');
  const mapX = axisMap(layout, 'x', s, new Map());
  const mapY = axisMap(layout, 'y', s, heights);
  return moved.map((b) => b.kind === 'ink'
    // Ink is not part of the layout: it just scales about the fitted member.
    ? { ...b, ...sized.get(b.id)!, x: at.x + (b.x - m.x) * s, y: at.y + (b.y - m.y) * s }
    : { ...b, ...sized.get(b.id)!, x: at.x + mapX(b.x) - mapX(m.x), y: at.y + mapY(b.y) - mapY(m.y) });
}

/** The nearest of start/centre/end alignment along `axis`, or the current position if beyond `within`. */
function aligned(m: Rect, t: Rect, axis: Axis, within: number): number {
  const size = sizeOf[axis];
  const options = [t[axis], t[axis] + (t[size] - m[size]) / 2, t[axis] + t[size] - m[size]];
  const near = options.reduce((a, b) => (Math.abs(b - m[axis]) < Math.abs(a - m[axis]) ? b : a));
  return Math.abs(near - m[axis]) <= within ? near : m[axis];
}

const area = (a: Rect, b: Rect) => Math.max(0, shared(a, b, 'x')) * Math.max(0, shared(a, b, 'y'));

/** True when any dragged tile would cover a stationary one more than it did where it was released. */
function collides(next: TileBox[], moved: TileBox[], still: TileBox[]): boolean {
  return next.some((b, i) => b.kind !== 'ink' && still.some((o) => area(b, o) > area(moved[i], o) + 0.5));
}

/** textHeight(id, width) returns the wrapped height at that width with unchanged font. */
export function settleDock(
  moved: TileBox[], targets: TileBox[], hit: DockHit, minSide: number,
  textHeight: (id: string, w: number) => number,
): Record<string, { x: number; y: number; w: number; h: number }> {
  const record = (boxes: TileBox[]) => Object.fromEntries(boxes.map(({ id, x, y, w, h }) => [id, { x, y, w, h }]));
  const dragged = new Set(moved.map((b) => b.id));
  const still = targets.filter((b) => b.kind !== 'ink' && !dragged.has(b.id));
  const m = moved.find((b) => b.id === hit.movingId);
  const t = still.find((b) => b.id === hit.targetId);
  if (!m || !t || m.kind === 'ink') return record(moved);

  const { side } = hit;
  const axis = axisOf(side);
  const cross = across(axis);
  const stacked = axis === 'y';
  const text = m.kind === 'text';
  // Text never scales: it only takes a new width when stacked.
  const s = text && !stacked ? 1 : t[sizeOf[cross]] / m[sizeOf[cross]];
  // A tile already below the minimum may grow, but nothing is shrunk past it.
  const fits = (v: number) => v * s >= Math.min(v, minSide) - 1e-9;
  const scalable = moved.every((b) => b.kind === 'ink' || (b.kind === 'text'
    ? b !== m || fits(b.w)
    : s >= MIN_SCALE && s <= MAX_SCALE && fits(b.w) && fits(b.h)));

  if (scalable && !(text && !stacked)) {
    const w = stacked ? t.w : m.w * s;
    const h = !stacked ? t.h : text ? textHeight(m.id, w) : m.h * s;
    const at = { x: 0, y: 0, w, h };
    at[axis] = docked(at[sizeOf[axis]], t, side);
    at[cross] = t[cross];
    const next = fit(moved, m, at, s, textHeight);
    if (!collides(next, moved, still)) return record(next);
  }

  const delta = { x: 0, y: 0 };
  delta[axis] = docked(m[sizeOf[axis]], t, side) - m[axis];
  delta[cross] = aligned(m, t, cross, text ? TEXT_ALIGN : Infinity) - m[cross];
  const next = moved.map((b) => ({ ...b, x: b.x + delta.x, y: b.y + delta.y }));
  return record(collides(next, moved, still) ? moved : next);
}
