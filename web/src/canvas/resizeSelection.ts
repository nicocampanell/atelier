import type { Corner } from '../state/board';
import type { TileBox } from './geometry';

type Box = { x: number; y: number; w: number; h: number };
type Axis = 'x' | 'y';

/** Facing cards this close (world px) with enough shared edge are joined; old boards used a 28 px gutter. */
const JOIN_GAP = 29.5;
const joins = (a: TileBox, b: TileBox, other: Axis) => {
  const depth = other === 'x' ? 'w' : 'h';
  const shared = Math.min(a[other] + a[depth], b[other] + b[depth]) - Math.max(a[other], b[other]);
  return shared >= Math.max(12, 0.2 * Math.min(a[depth], b[depth]));
};

export function selectionBounds(members: Box[]) {
  const x = Math.min(...members.map((m) => m.x));
  const y = Math.min(...members.map((m) => m.y));
  const w = Math.max(...members.map((m) => m.x + m.w)) - x;
  const h = Math.max(...members.map((m) => m.y + m.h)) - y;
  return { x, y, w, h };
}

/** A card that is already small never holds the set back further than half size. */
export function groupMinScale(members: TileBox[], minSide: (member: TileBox) => number) {
  return Math.max(...members.map((m) => {
    const side = Math.min(m.w, m.h);
    return side > 0 ? Math.min(minSide(m) / side, 0.5) : 0.5;
  }));
}

/**
 * The stretches of one axis that keep their length while the set scales: gutters between joined tiles, minus
 * anything a selected card spans. No card contains one, so every card scales exactly, aligned edges stay aligned
 * and nothing can overlap. A gutter bridged by a wider card therefore scales with that card.
 */
function fixedGaps(members: TileBox[], axis: Axis) {
  const [other, side] = axis === 'x' ? (['y', 'w'] as const) : (['x', 'h'] as const);
  const gaps: [number, number][] = [];
  members.forEach((a) => members.forEach((b) => {
    if (a.kind === 'ink' || b.kind === 'ink' || a[axis] >= b[axis]) return;
    const gap = b[axis] - a[axis] - a[side];
    if (gap > 0 && gap <= JOIN_GAP && joins(a, b, other)) gaps.push([a[axis] + a[side], b[axis]]);
  }));
  let free = gaps;
  for (const m of members) {
    const from = m[axis];
    const to = from + m[side];
    free = free.flatMap(([a, b]) => ([[a, Math.min(b, from)], [Math.max(a, to), b]] as [number, number][]).filter(([x, y]) => y > x));
  }
  const merged: [number, number][] = [];
  for (const [a, b] of free.sort((p, q) => p[0] - q[0])) {
    const last = merged[merged.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else merged.push([a, b]);
  }
  /** Fixed length lying before `at`. */
  return (at: number) => merged.reduce((sum, [a, b]) => sum + Math.max(0, Math.min(at, b) - a), 0);
}

/**
 * Text rewraps at its scaled width with the same font, so its height is measured rather than scaled. Whatever
 * is stacked under it moves with it, keeping the gap.
 */
function rewrap(members: TileBox[], out: Record<string, Box>, textHeight: (id: string, w: number) => number) {
  const done: TileBox[] = [];
  const next: Record<string, Box> = {};
  for (const m of [...members].sort((a, b) => a.y - b.y)) {
    const box = out[m.id];
    const above = done.filter((a) => a.kind !== 'ink' && m.kind !== 'ink' && m.y - a.y - a.h >= -0.5 && m.y - a.y - a.h <= JOIN_GAP && joins(a, m, 'x'));
    const y = above.length
      ? Math.max(...above.map((a) => next[a.id].y + next[a.id].h + box.y - out[a.id].y - out[a.id].h))
      : box.y;
    next[m.id] = { ...box, y, h: m.kind === 'text' ? textHeight(m.id, box.w) : box.h };
    done.push(m);
  }
  return next;
}

export function prepareSelectionResize(members: TileBox[], corner: Corner, minScale: number, textHeight?: (id: string, w: number) => number) {
  const bounds = selectionBounds(members);
  const fixedX = fixedGaps(members, 'x');
  const fixedY = fixedGaps(members, 'y');
  const keptW = fixedX(bounds.x + bounds.w);
  const keptH = fixedY(bounds.y + bounds.h);
  // Only this much of the set scales, so the dragged corner travels along its diagonal.
  const w = bounds.w - keptW;
  const h = bounds.h - keptH;
  const sx = corner[1] === 'r' ? 1 : -1;
  const sy = corner[0] === 'b' ? 1 : -1;
  return (dx: number, dy: number): Record<string, Box> => {
    const scale = Math.max(minScale, 1 + (sx * dx * w + sy * dy * h) / (w * w + h * h));
    const left = sx > 0 ? bounds.x : bounds.x + bounds.w - (w * scale + keptW);
    const top = sy > 0 ? bounds.y : bounds.y + bounds.h - (h * scale + keptH);
    const out: Record<string, Box> = Object.fromEntries(members.map((m) => [m.id, {
      x: left + (m.x - bounds.x) * scale + fixedX(m.x) * (1 - scale),
      y: top + (m.y - bounds.y) * scale + fixedY(m.y) * (1 - scale),
      w: m.w * scale,
      h: m.h * scale,
    }]));
    if (!textHeight || !members.some((m) => m.kind === 'text')) return out;
    const wrapped = rewrap(members, out, textHeight);
    if (sy > 0) return wrapped;
    // A top grip holds the bottom edge, whatever the new text heights add up to.
    const after = selectionBounds(Object.values(wrapped));
    const shift = bounds.y + bounds.h - after.y - after.h;
    for (const box of Object.values(wrapped)) box.y += shift;
    return wrapped;
  };
}
