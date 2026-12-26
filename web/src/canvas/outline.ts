/** Group membership and the outline around a group: pure, world px, independent of zoom. */
import { OUTLINE_PAD, OUTLINE_RADIUS, type TileBox } from './geometry';

/** Widest card gap that still joins (older boards docked at 28). */
const MAX_GAP = 29.5;
const MIN_SHARED_PX = 12, MIN_SHARED = 0.2;
/** Steps in the outline shorter than this are flattened outwards. */
const KINK = 4;
/** Notches, slivers and holes narrower than this are filled. */
const SLIVER = 8;

const overlap = (a: number, aSize: number, b: number, bSize: number) => Math.min(a + aSize, b + bSize) - Math.max(a, b);
const enough = (shared: number, a: number, b: number) => shared >= Math.max(MIN_SHARED_PX, MIN_SHARED * Math.min(a, b));

function connected(a: TileBox, b: TileBox): boolean {
  const ox = overlap(a.x, a.w, b.x, b.w);
  const oy = overlap(a.y, a.h, b.y, b.h);
  return (-ox <= MAX_GAP && enough(oy, a.h, b.h)) || (-oy <= MAX_GAP && enough(ox, a.w, b.w));
}

export type Group = { id: string; boxes: TileBox[]; liquid: boolean };

/** Each singleton or connected set has one contour, identified by its smallest member id. */
export function connectedGroups(boxes: TileBox[], moving?: ReadonlySet<string>, zoom = 1): Group[] {
  const members = boxes.filter((b) => b.kind !== 'ink');
  const active = new Set<string>();
  const parents = members.map((_, i) => i);
  const root = (i: number) => {
    while (i !== parents[i]) i = parents[i] = parents[parents[i]];
    return i;
  };
  // Sweep left to right: only cards that start within reach of this one's right edge can join it.
  // Grouping runs on every drag step, so comparing all pairs stalls large boards.
  const reach = Math.max(MAX_GAP, 2 * OUTLINE_PAD + 24 / zoom);
  const byX = parents.slice().sort((i, j) => members[i].x - members[j].x);
  for (let k = 0; k < byX.length; k++) {
    const i = byX[k], a = members[i];
    if (a.folder) continue;
    for (let l = k + 1; l < byX.length && members[byX[l]].x <= a.x + a.w + reach; l++) {
      const j = byX[l], b = members[j];
      if (b.folder) continue;
      // Share a filter before the silhouettes touch. Liquid owns the actual merge distance.
      if (moving && moving.has(a.id) !== moving.has(b.id) &&
        overlap(a.x, a.w, b.x, b.w) > -2 * OUTLINE_PAD - 24 / zoom &&
        overlap(a.y, a.h, b.y, b.h) > -2 * OUTLINE_PAD - 24 / zoom) {
        active.add(a.id);
        parents[root(j)] = root(i);
      } else if (connected(a, b)) parents[root(j)] = root(i);
    }
  }
  const groups = new Map<number, Group>();
  members.forEach((box, i) => {
    const key = root(i);
    const group = groups.get(key) ?? { id: box.id, boxes: [], liquid: false };
    group.boxes.push(box);
    group.liquid ||= active.has(box.id);
    groups.set(key, group);
  });
  return [...groups.values()].map(group => {
    group.boxes.sort((a, b) => a.id.localeCompare(b.id));
    group.id = group.boxes[0].id;
    return group;
  });
}

type Point = [number, number];

/** SVG path of the union of the cards grown by `pad`: one closed sub-path per boundary, holes included. */
export function outlinePath(boxes: readonly TileBox[], pad = OUTLINE_PAD, radius = OUTLINE_RADIUS): string {
  const rects = boxes.filter((b) => b.kind !== 'ink')
    .map((b) => [b.x - pad, b.y - pad, b.x + b.w + pad, b.y + b.h + pad]);
  if (!rects.length) return '';
  if (rects.length === 1) {
    const [x, y, r, b] = rects[0];
    return rounded([[r, y], [r, b], [x, b], [x, y]], radius);
  }
  // Coordinate-compressed grid: cell (i, j) spans xs[i]..xs[i+1] by ys[j]..ys[j+1].
  const xs = [...new Set(rects.flatMap((r) => [r[0], r[2]]))].sort((a, b) => a - b);
  const ys = [...new Set(rects.flatMap((r) => [r[1], r[3]]))].sort((a, b) => a - b);
  const xi = new Map(xs.map((v, i) => [v, i]));
  const yi = new Map(ys.map((v, i) => [v, i]));
  const cols = xs.length - 1, rows = ys.length - 1;
  const grid = new Uint8Array(cols * rows);
  for (const [x0, y0, x1, y1] of rects) {
    const from = xi.get(x0)!, to = xi.get(x1)!;
    for (let j = yi.get(y0)!, end = yi.get(y1)!; j < end; j++) grid.fill(1, j * cols + from, j * cols + to);
  }
  fillSlivers(grid, xs, ys);
  return trace(grid, xs, ys).map((loop) => rounded(flatten(loop), radius)).join('');
}

/** Fills empty runs narrower than SLIVER that are closed at both ends, along rows and columns. */
function fillSlivers(grid: Uint8Array, xs: number[], ys: number[]): void {
  const cols = xs.length - 1, rows = ys.length - 1;
  const sweep = (lines: number, cuts: number[], lineStep: number, step: number) => {
    let changed = false;
    for (let line = 0; line < lines; line++) {
      let last = -1;
      for (let i = 0, at = line * lineStep; i < cuts.length - 1; i++, at += step) {
        if (!grid[at]) continue;
        if (last >= 0 && i > last + 1 && cuts[i] - cuts[last + 1] < SLIVER) {
          for (let k = last + 1; k < i; k++) grid[line * lineStep + k * step] = 1;
          changed = true;
        }
        last = i;
      }
    }
    return changed;
  };
  // A filled run can close another across the other axis.
  for (let changed = true; changed;) {
    changed = sweep(rows, xs, cols, 1);
    changed = sweep(cols, ys, 1, cols) || changed;
  }
}

/** Boundary loops with the filled side on the right of travel: outer edges clockwise on screen, holes reversed. */
function trace(grid: Uint8Array, xs: number[], ys: number[]): Point[][] {
  const cols = xs.length - 1, rows = ys.length - 1;
  // Vertex key = j * stride + i. Directions: 0 right, 1 down, 2 left, 3 up, stored as a bit mask per vertex.
  const stride = xs.length;
  const out = new Uint8Array(stride * ys.length);
  // Only filled cells are visited, with neighbours read directly: this is the hot loop on big boards.
  for (let j = 0, at = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++, at++) {
      if (!grid[at]) continue;
      const v = j * stride + i;
      if (j === 0 || !grid[at - cols]) out[v] |= 1;
      if (i === cols - 1 || !grid[at + 1]) out[v + 1] |= 2;
      if (j === rows - 1 || !grid[at + cols]) out[v + stride + 1] |= 4;
      if (i === 0 || !grid[at - 1]) out[v + stride] |= 8;
    }
  }
  const move = [1, stride, -1, -stride];
  const loops: Point[][] = [];
  for (let start = 0; start < out.length; start++) {
    while (out[start]) {
      const loop: Point[] = [];
      let v = start;
      let dir = 31 - Math.clz32(out[start] & -out[start]);
      let first = -1;
      while (out[v] & (1 << dir)) {
        out[v] &= ~(1 << dir);
        if (first < 0) first = dir;
        v += move[dir];
        // Where two cells touch at a corner, turning right keeps their boundaries apart.
        const next = [(dir + 1) % 4, dir, (dir + 3) % 4].find((d) => out[v] & (1 << d));
        const turned = next ?? first;
        if (turned !== dir) loop.push([xs[v % stride], ys[Math.floor(v / stride)]]);
        if (next === undefined) break;
        dir = next;
      }
      loops.push(loop);
    }
  }
  return loops;
}

/**
 * Removes steps shorter than KINK (two nearly aligned neighbours) by pushing the inner edge out to the outer one.
 * Consecutive vertices always alternate between horizontal and vertical edges, before and after.
 */
function flatten(loop: Point[]): Point[] {
  const points = loop.map(([x, y]): Point => [x, y]);
  for (let i = 0; i < points.length && points.length > 4; i++) {
    const n = points.length;
    const at = (k: number) => points[(i + k + n) % n];
    const a = at(-1), b = at(0), c = at(1), d = at(2);
    const length = Math.abs(c[0] - b[0]) + Math.abs(c[1] - b[1]);
    if (length >= KINK) continue;
    // A step: the edges before and after the short one run the same way.
    const before = [Math.sign(b[0] - a[0]), Math.sign(b[1] - a[1])];
    if (before[0] !== Math.sign(d[0] - c[0]) || before[1] !== Math.sign(d[1] - c[1])) continue;
    const axis = before[0] ? 1 : 0;
    // Outside is to the left of travel.
    const outward = before[0] ? -before[0] : before[1];
    if ((c[axis] - b[axis]) * outward > 0) a[axis] = b[axis] = c[axis];
    else c[axis] = d[axis] = b[axis];
    for (const j of [(i + 1) % n, i].sort((p, q) => q - p)) points.splice(j, 1);
    i = -1;
  }
  return points;
}

const num = (v: number) => Math.round(v * 100) / 100;

/** Every corner is an arc, limited to half of each adjoining edge. */
function rounded(points: Point[], radius: number): string {
  const n = points.length;
  let d = '';
  for (let i = 0; i < n; i++) {
    const [px, py] = points[(i + n - 1) % n];
    const [x, y] = points[i];
    const [nx, ny] = points[(i + 1) % n];
    const before = Math.abs(x - px) + Math.abs(y - py);
    const after = Math.abs(nx - x) + Math.abs(ny - y);
    const r = Math.min(radius, before / 2, after / 2);
    const inX = Math.sign(x - px), inY = Math.sign(y - py);
    const outX = Math.sign(nx - x), outY = Math.sign(ny - y);
    const sweep = inX * outY - inY * outX > 0 ? 1 : 0;
    d += `${i ? 'L' : 'M'}${num(x - inX * r)} ${num(y - inY * r)}A${num(r)} ${num(r)} 0 0 ${sweep} ${num(x + outX * r)} ${num(y + outY * r)}`;
  }
  return `${d}Z`;
}

/** What pressing an unselected tile selects: its whole group first, then single tiles once inside it. */
export function pressSelection(boxes: TileBox[], selected: ReadonlySet<string>, id: string): string[] {
  const members = connectedGroups(boxes).find((g) => g.boxes.some((b) => b.id === id))?.boxes.map((b) => b.id);
  return !members || members.some((m) => selected.has(m)) ? [id] : members;
}

/** Farthest one side stretches, world px. */
const REACH = 16;
const SAMPLES = 32;

/**
 * One padded card outline whose edges swell toward neighbours nearer than `from`: highest at the
 * middle of the shared edge, tapering to nothing at its ends.
 */
export function bulgedOutline(box: TileBox, others: readonly TileBox[], from = 2 * OUTLINE_PAD + 24, pad = OUTLINE_PAD, radius = OUTLINE_RADIUS): string {
  const x0 = box.x - pad, y0 = box.y - pad, x1 = box.x + box.w + pad, y1 = box.y + box.h + pad;
  const r = Math.min(radius, (x1 - x0) / 2, (y1 - y0) / 2);
  // Sides in drawing order: top, right, bottom, left. Each runs clockwise between its corners.
  const sides = [0, 1, 2, 3].map((side) => {
    const flat = side % 2 === 0; // runs along x
    const [axis, size, along, length] = flat ? (['y', 'h', 'x', 'w'] as const) : (['x', 'w', 'y', 'h'] as const);
    const out = side === 1 || side === 2 ? 1 : -1;
    const near = others.flatMap((o) => {
      if (o.id === box.id) return [];
      const gap = out > 0 ? o[axis] - (box[axis] + box[size]) : box[axis] - (o[axis] + o[size]);
      const shared = overlap(box[along], box[length], o[along], o[length]);
      if (gap <= 0 || gap >= from || shared <= 0) return [];
      const t = Math.min(1, (from - gap) / (from - 2 * pad));
      const mid = Math.max(box[along], o[along]) + shared / 2;
      return [{ mid, half: shared / 2, height: REACH * t * t * (3 - 2 * t) }];
    });
    return Array.from({ length: SAMPLES + 1 }, (_, i): Point => {
      const step = (side < 2 ? i : SAMPLES - i) / SAMPLES;
      const p = (flat ? x0 + r + step * (x1 - x0 - 2 * r) : y0 + r + step * (y1 - y0 - 2 * r));
      const swell = Math.max(0, ...near.map(({ mid, half, height }) => height * Math.max(0, 1 - ((p - mid) / half) ** 2) ** 5));
      const edge = [y0, x1, y1, x0][side] + out * swell;
      return flat ? [p, edge] : [edge, p];
    });
  });
  const corners: Point[] = [[x1, y0], [x1, y1], [x0, y1], [x0, y0]];
  return sides.map((points, side) => {
    const next = sides[(side + 1) % 4][0];
    return `${side ? '' : `M${points[0].join(' ')}`}${points.slice(1).map((p) => `L${p.join(' ')}`).join('')}Q${corners[side].join(' ')} ${next.join(' ')}`;
  }).join('') + 'Z';
}
