// Freehand drawings: the data a drawing stores, its validation, and the outline each stroke is drawn with.

export const INK_STYLES = ['rough', 'smooth', 'tapered'] as const;
export type InkStyle = (typeof INK_STYLES)[number];

export interface Pen {
  /** 'ink' follows the theme's text color; anything else is #rrggbb. */
  color: string;
  /** Stroke width in world px. */
  size: number;
  style: InkStyle;
}

export interface Ink extends Pen {
  /** Flat [x, y, x, y, ...] lists, relative to the drawing's top-left at its natural size. */
  strokes: number[][];
}

export interface Drawing {
  x: number;
  y: number;
  w: number;
  h: number;
  ink: Ink;
}

export const MIN_SIZE = 1;
export const MAX_SIZE = 40;
export const DEFAULT_PEN: Pen = { color: 'ink', size: 8, style: 'rough' };
/** Numbers (two per point) one drawing may hold; keeps its synced text well under the server's limit. */
export const MAX_NUMBERS = 16_000;

export const inkColor = (color: string) => (color === 'ink' ? 'var(--text)' : color);
/** Each drawing's reference id comes from its board item, so every device resolves the same one. */
export const inkRefId = (itemId: string) => `u-ink-${itemId}`;

const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export function parsePen(v: unknown): Pen | null {
  if (!v || typeof v !== 'object') return null;
  const { color, size, style } = v as Record<string, unknown>;
  if (typeof color !== 'string' || !(color === 'ink' || /^#[0-9a-f]{6}$/i.test(color))) return null;
  if (!fin(size) || size < MIN_SIZE || size > MAX_SIZE || !INK_STYLES.includes(style as InkStyle)) return null;
  return { color, size, style: style as InkStyle };
}

/** Validates stored or synced ink; null when it is unusable. */
export function parseInk(v: unknown): Ink | null {
  const pen = parsePen(v);
  const strokes = (v as { strokes?: unknown } | null)?.strokes;
  if (!pen || !Array.isArray(strokes) || !strokes.length) return null;
  let total = 0;
  for (const s of strokes) {
    if (!Array.isArray(s) || s.length < 2 || s.length % 2 || !s.every(fin)) return null;
    total += s.length;
  }
  return total <= MAX_NUMBERS ? { ...pen, strokes } : null;
}

/** A drawing as the text of a server board item. `w`/`h` are the natural size the points live in. */
export const inkToText = (ink: Ink, w: number, h: number) => JSON.stringify({ v: 1, w, h, ...ink });

export function inkFromText(text: string | null): { ink: Ink; w: number; h: number } | null {
  try {
    const o = JSON.parse(text ?? '') as { w?: unknown; h?: unknown } | null;
    const ink = parseInk(o);
    return ink && o && fin(o.w) && fin(o.h) && o.w > 0 && o.h > 0 && o.w <= 20_000 && o.h <= 20_000 ? { ink, w: o.w, h: o.h } : null;
  } catch {
    return null;
  }
}

const round = (n: number) => Math.round(n * 10) / 10;

/** Halves the points of an extremely long stroke until it fits. */
export function thin(stroke: number[]): number[] {
  let s = stroke;
  while (s.length > MAX_NUMBERS / 2) s = s.filter((_, i) => i % 4 < 2 || i >= s.length - 2);
  return s;
}

/** Turns strokes in world coordinates into a drawing with tight bounds. */
export function buildDrawing(world: number[][], pen: Pen): Drawing {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const s of world)
    for (let i = 0; i < s.length; i += 2) {
      x0 = Math.min(x0, s[i]);
      x1 = Math.max(x1, s[i]);
      y0 = Math.min(y0, s[i + 1]);
      y1 = Math.max(y1, s[i + 1]);
    }
  const pad = pen.size * 0.6 + 2; // room for the rough edge
  const x = round(x0 - pad);
  const y = round(y0 - pad);
  const strokes = world.map((s) => s.map((n, i) => round(n - (i % 2 ? y : x))));
  return { x, y, w: round(x1 + pad - x), h: round(y1 + pad - y), ink: { ...pen, strokes } };
}

/** The strokes of a placed drawing back in world coordinates. */
export const worldStrokes = (d: Drawing) => d.ink.strokes.map((s) => s.map((n, i) => n + (i % 2 ? d.y : d.x)));

type P = [number, number];

/** Repeatable -1..1 noise, so a stroke keeps its edge between renders and while it grows. */
const noise = (i: number, side: number) => {
  const n = Math.sin(i * 12.9898 + side * 78.233) * 43758.5453;
  return (n - Math.floor(n)) * 2 - 1;
};

/** Eases out hand jitter, then spaces points evenly along the line. */
function resample(s: number[], step: number): P[] {
  const out: P[] = [[s[0], s[1]]];
  let [qx, qy] = [s[0], s[1]];
  const push = (tx: number, ty: number) => {
    let [lx, ly] = out[out.length - 1];
    let d = Math.hypot(tx - lx, ty - ly);
    while (d >= step) {
      lx += ((tx - lx) / d) * step;
      ly += ((ty - ly) / d) * step;
      out.push([lx, ly]);
      d = Math.hypot(tx - lx, ty - ly);
    }
  };
  for (let i = 2; i < s.length; i += 2) {
    qx += (s[i] - qx) * 0.55;
    qy += (s[i + 1] - qy) * 0.55;
    push(qx, qy);
  }
  push(s[s.length - 2], s[s.length - 1]);
  return out;
}

const n2 = (n: number) => Math.round(n * 100) / 100;

/** Closed SVG outline (to be filled) of one stroke. */
export function strokePath(s: number[], { size, style }: Pick<Pen, 'size' | 'style'>): string {
  const step = Math.max(1, size * (style === 'rough' ? 0.4 : 0.3));
  const pts = resample(s, step);
  const n = pts.length;
  const r = size / 2;
  const wobble = style === 'rough' ? 0.2 : 0;
  const radius = (i: number, side: number) => {
    const taper = style === 'tapered' ? Math.min(1, 0.2 + (i * step) / (size * 5), 0.2 + ((n - 1 - i) * step) / (size * 5)) : 1;
    return r * taper * (1 + wobble * noise(i, side));
  };
  const outline: P[] = [];
  if (n === 1) {
    for (let k = 0; k < 10; k++) {
      const a = (k / 10) * Math.PI * 2;
      const q = r * (1 + wobble * noise(k, 3));
      outline.push([pts[0][0] + Math.cos(a) * q, pts[0][1] + Math.sin(a) * q]);
    }
  } else {
    const angle = (i: number) => {
      const a = pts[Math.max(0, i - 1)];
      const b = pts[Math.min(n - 1, i + 1)];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    };
    const at = (i: number, a: number, q: number): P => [pts[i][0] + Math.cos(a) * q, pts[i][1] + Math.sin(a) * q];
    const cap = (i: number, from: number, side: number) => {
      for (let k = 1; k < 5; k++) outline.push(at(i, from + (k / 5) * Math.PI, radius(i, side) * (1 + wobble * 0.5 * noise(k, side))));
    };
    for (let i = 0; i < n; i++) outline.push(at(i, angle(i) - Math.PI / 2, radius(i, 1)));
    cap(n - 1, angle(n - 1) - Math.PI / 2, 4);
    for (let i = n - 1; i >= 0; i--) outline.push(at(i, angle(i) + Math.PI / 2, radius(i, 2)));
    cap(0, angle(0) + Math.PI / 2, 5);
  }
  // Quadratic curves through the midpoints round every corner of the outline.
  const mid = (a: P, b: P) => `${n2((a[0] + b[0]) / 2)} ${n2((a[1] + b[1]) / 2)}`;
  let d = `M${mid(outline[outline.length - 1], outline[0])}`;
  outline.forEach((p, i) => {
    d += `Q${n2(p[0])} ${n2(p[1])} ${mid(p, outline[(i + 1) % outline.length])}`;
  });
  return `${d}Z`;
}

export const inkPath = (ink: Ink) => ink.strokes.map((s) => strokePath(s, ink)).join('');

/** The plain center lines, stroked invisibly to catch clicks. */
export const inkCenterline = (ink: Ink) =>
  ink.strokes.map((s) => `M${s[0]} ${s[1]}${s.length === 2 ? 'h.01' : s.slice(2).reduce((d, v, i) => d + (i % 2 ? ` ${v}` : `L${v}`), '')}`).join('');

const PEN_KEY = 'atelier.pen.v1';

export function loadPen(): Pen {
  try {
    const saved = parsePen(JSON.parse(localStorage.getItem(PEN_KEY) ?? 'null'));
    return saved ? { ...saved, style: 'rough' } : DEFAULT_PEN;
  } catch {
    return DEFAULT_PEN;
  }
}

export function savePen(pen: Pen): void {
  try {
    localStorage.setItem(PEN_KEY, JSON.stringify(pen));
  } catch {
    /* storage unavailable or full */
  }
}
