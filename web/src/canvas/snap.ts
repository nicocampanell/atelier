import type { Corner } from '../state/board';

/**
 * Magnetic edge alignment for free canvas tiles. Pure: Canvas feeds it the raw (unsnapped) gesture and gets the
 * position to apply, the lock to feed back next frame, and the touching tile pair (if any) for the liquid merge.
 *
 * - Edges only (left/right vs left/right, top/bottom vs top/bottom), never a grid.
 * - Thresholds are screen px, converted to world units with the zoom, so the pull feels the same at any zoom.
 * - Hysteresis: a line is acquired within ACQUIRE px and held until the raw edge is more than RELEASE px away.
 * - Only tiles within REACH px of the gesture on the other axis count, so far-away tiles never tug.
 */

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
  pad?: number;
  id?: string;
}

/**
 * Two tiles whose padded frames touch edge to edge, as their real outer boxes in world coordinates (no pad).
 * Decorative only (the liquid merge); nothing is stored or grouped. `id` is set when the input boxes carried one.
 */
export interface Contact {
  a: Box;
  b: Box;
}

export const ACQUIRE = 6;
export const RELEASE = 10;
export const REACH = 120;
/** Padded frames count as touching within this many screen px, and must share at least MIN_OVERLAP screen px of edge. */
export const CONTACT = 1.5;
export const MIN_OVERLAP = 12;

/** A held line. `edge` is which edge of the moving box is stuck to it (0 = left/top, 1 = right/bottom). */
export interface AxisLock {
  line: number;
  edge: 0 | 1;
}
export interface MoveLock {
  x: AxisLock | null;
  y: AxisLock | null;
}
export const NO_LOCK: MoveLock = { x: null, y: null };

export interface ResizeLock {
  axis: 'x' | 'y';
  line: number;
}

function outline({ x, y, w, h, pad = 0 }: Box): Box {
  return { x: x - pad, y: y - pad, w: w + 2 * pad, h: h + 2 * pad };
}

function bounds(boxes: Box[]): Box {
  const x0 = Math.min(...boxes.map((b) => b.x));
  const y0 = Math.min(...boxes.map((b) => b.y));
  const x1 = Math.max(...boxes.map((b) => b.x + b.w));
  const y1 = Math.max(...boxes.map((b) => b.y + b.h));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** Empty space between two 1D ranges (0 when they overlap). */
const gap = (a0: number, a1: number, b0: number, b1: number) => Math.max(0, Math.max(a0, b0) - Math.min(a1, b1));

/** Targets close enough to `b` along the axis perpendicular to `axis` to be worth aligning with. */
function nearby(b: Box, targets: Box[], axis: 'x' | 'y', reach: number): Box[] {
  return targets.filter((t) => (axis === 'x' ? gap(b.y, b.y + b.h, t.y, t.y + t.h) : gap(b.x, b.x + b.w, t.x, t.x + t.w)) <= reach);
}

const linesOf = (ts: Box[], axis: 'x' | 'y') => ts.flatMap((t) => (axis === 'x' ? [t.x, t.x + t.w] : [t.y, t.y + t.h]));

const real = ({ id, x, y, w, h }: Box): Box => (id === undefined ? { x, y, w, h } : { id, x, y, w, h });

/**
 * The best touching pair between `moving` tiles and `targets`: opposing edges only (right to left, bottom to top),
 * padded frames within CONTACT px of each other and sharing real perpendicular overlap. Parallel same-side
 * alignment (left to left) and merely nearby tiles never qualify. Individual tiles are compared, not group bounds.
 */
export function findContact(moving: Box[], targets: Box[], zoom: number): Contact | null {
  const tol = CONTACT / zoom;
  const minOverlap = MIN_OVERLAP / zoom;
  let best: { score: number; a: Box; b: Box } | null = null;
  for (const m of moving) {
    const mo = outline(m);
    for (const t of targets) {
      const to = outline(t);
      const overlapY = Math.min(mo.y + mo.h, to.y + to.h) - Math.max(mo.y, to.y);
      const overlapX = Math.min(mo.x + mo.w, to.x + to.w) - Math.max(mo.x, to.x);
      const touchX = Math.abs(to.x - (mo.x + mo.w)) <= tol || Math.abs(mo.x - (to.x + to.w)) <= tol;
      const touchY = Math.abs(to.y - (mo.y + mo.h)) <= tol || Math.abs(mo.y - (to.y + to.h)) <= tol;
      const score = Math.max(touchX && overlapY >= minOverlap ? overlapY : 0, touchY && overlapX >= minOverlap ? overlapX : 0);
      if (score > 0 && (!best || score > best.score)) best = { score, a: m, b: t };
    }
  }
  return best && { a: real(best.a), b: real(best.b) };
}

function solveMoveAxis(lo: number, hi: number, lines: number[], lock: AxisLock | null, acquire: number, release: number): { delta: number; lock: AxisLock | null } {
  if (lock && lines.includes(lock.line)) {
    const pos = lock.edge ? hi : lo;
    if (Math.abs(lock.line - pos) <= release) return { delta: lock.line - pos, lock };
  }
  let best: { delta: number; lock: AxisLock } | null = null;
  for (const line of lines) {
    for (const edge of [0, 1] as const) {
      const delta = line - (edge ? hi : lo);
      if (Math.abs(delta) <= acquire && (!best || Math.abs(delta) < Math.abs(best.delta))) best = { delta, lock: { line, edge } };
    }
  }
  return best ?? { delta: 0, lock: null };
}

export interface MoveSnap {
  /** Translation to apply to every origin box (world px). Preserves the selection's relative spacing. */
  tx: number;
  ty: number;
  lock: MoveLock;
  contact: Contact | null;
}

/**
 * Snap a translation of `origin` by the raw (rawTx, rawTy). The selection moves as one rigid group:
 * its bounding box's edges are what align, so spacing between selected tiles never changes.
 */
export function snapMove(origin: Box[], rawTx: number, rawTy: number, targets: Box[], zoom: number, lock: MoveLock = NO_LOCK): MoveSnap {
  const acquire = ACQUIRE / zoom;
  const release = RELEASE / zoom;
  const reach = REACH / zoom;
  if (!origin.length || !targets.length) return { tx: rawTx, ty: rawTy, lock: NO_LOCK, contact: null };
  const b = bounds(origin.map(outline));
  const raw: Box = { ...b, x: b.x + rawTx, y: b.y + rawTy };
  const edges = targets.map(outline);
  const sx = solveMoveAxis(raw.x, raw.x + raw.w, linesOf(nearby(raw, edges, 'x', reach), 'x'), lock.x, acquire, release);
  const sy = solveMoveAxis(raw.y, raw.y + raw.h, linesOf(nearby(raw, edges, 'y', reach), 'y'), lock.y, acquire, release);
  const tx = rawTx + sx.delta;
  const ty = rawTy + sy.delta;
  const contact = findContact(origin.map((o) => ({ ...o, x: o.x + tx, y: o.y + ty })), targets, zoom);
  return { tx, ty, lock: { x: sx.lock, y: sy.lock }, contact };
}

export interface ResizeSnap {
  box: Box;
  lock: ResizeLock | null;
  contact: Contact | null;
}

/**
 * Snap an aspect-locked corner resize. `raw` is what resizeFromCorner returned for the unsnapped pointer;
 * `o` is the box at gesture start. The opposite corner stays fixed and the aspect ratio is kept, so the dragged
 * corner can align with one line (a vertical or a horizontal edge) at a time by choosing the scale. Scales that
 * would drop below `min` (the smallest allowed short side) are never offered.
 */
export function snapResize(o: Box, corner: Corner, raw: Box, min: number, targets: Box[], zoom: number, lock: ResizeLock | null = null): ResizeSnap {
  const acquire = ACQUIRE / zoom;
  const release = RELEASE / zoom;
  const reach = REACH / zoom;
  const right = corner[1] === 'r';
  const bottom = corner[0] === 'b';
  const minScale = min / Math.min(o.w, o.h);
  const fixedX = right ? o.x : o.x + o.w;
  const fixedY = bottom ? o.y : o.y + o.h;
  const pad = o.pad ?? 0;
  const outer = outline({ ...raw, pad });
  const edges = targets.map(outline);
  const lines = (axis: 'x' | 'y') => linesOf(nearby(outer, edges, axis, reach), axis);
  const edgeX = right ? outer.x + outer.w : outer.x;
  const edgeY = bottom ? outer.y + outer.h : outer.y;
  /** Scale that puts the dragged edge of `axis` on `line`, or null when that is not an allowed size. */
  const scaleFor = (axis: 'x' | 'y', line: number) => {
    const distance = axis === 'x' ? (right ? line - fixedX : fixedX - line) : (bottom ? line - fixedY : fixedY - line);
    const s = (distance - pad) / (axis === 'x' ? o.w : o.h);
    return s >= minScale - 1e-9 ? Math.max(s, minScale) : null;
  };
  const pos = (axis: 'x' | 'y') => (axis === 'x' ? edgeX : edgeY);

  let pick: { axis: 'x' | 'y'; line: number; scale: number } | null = null;
  if (lock && Math.abs(lock.line - pos(lock.axis)) <= release && lines(lock.axis).includes(lock.line)) {
    const scale = scaleFor(lock.axis, lock.line);
    if (scale !== null) pick = { ...lock, scale };
  }
  if (!pick) {
    let bestDist = acquire + 1e-9;
    for (const axis of ['x', 'y'] as const) {
      for (const line of lines(axis)) {
        const dist = Math.abs(line - pos(axis));
        const scale = dist <= bestDist ? scaleFor(axis, line) : null;
        if (scale !== null) {
          bestDist = dist;
          pick = { axis, line, scale };
        }
      }
    }
  }
  const withMeta = (b: Box): Box => ({ ...b, pad, id: o.id });
  if (!pick) return { box: raw, lock: null, contact: findContact([withMeta(raw)], targets, zoom) };
  const w = o.w * pick.scale;
  const h = o.h * pick.scale;
  const box: Box = { x: right ? o.x : o.x + o.w - w, y: bottom ? o.y : o.y + o.h - h, w, h };
  return { box, lock: { axis: pick.axis, line: pick.line }, contact: findContact([withMeta(box)], targets, zoom) };
}
