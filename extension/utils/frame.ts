// Figma draws its canvas in WebGL, so there is no element to measure. After the click selects a layer,
// Figma outlines it in its selection blue; find that rectangle in the screenshot.
import type { Rect } from "../entrypoints/overlay.content/geometry";

interface Pixels { data: Uint8ClampedArray; width: number; height: number }

/** Returns the area inside the outline (bitmap pixels), or null when no complete rectangle surrounds the point. */
export function findSelection({ data, width, height }: Pixels, point: { x: number; y: number }, dpr: number): Rect | null {
  const px = Math.round(point.x);
  const py = Math.round(point.y);
  if (px < 0 || py < 0 || px >= width || py >= height) return null;
  const blue = (x: number, y: number) => {
    const i = (y * width + x) * 4;
    return data[i]! < 90 && data[i + 1]! > 110 && data[i + 1]! < 195 && data[i + 2]! > 200;
  };
  const minRun = Math.round(16 * dpr);
  // A line is blue for at least minRun pixels across the ray that hit it; icons and text are shorter.
  const isLine = (x: number, y: number, dx: number, dy: number) => {
    let run = 1;
    for (const sign of [1, -1]) {
      for (let i = 1; run < minRun; i++) {
        const nx = x + dx * i * sign;
        const ny = y + dy * i * sign;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height || !blue(nx, ny)) break;
        run++;
      }
    }
    return run >= minRun;
  };
  const edges = (start: number, step: number, limit: number, horizontal: boolean) => {
    const found: number[] = [];
    let previous = false;
    for (let v = start; v >= 0 && v < limit && found.length < 4; v += step) {
      const x = horizontal ? v : px;
      const y = horizontal ? py : v;
      const hit = blue(x, y) && isLine(x, y, horizontal ? 0 : 1, horizontal ? 1 : 0);
      if (hit && !previous) found.push(v);
      previous = hit;
    }
    return found;
  };
  const coverage = (from: number, to: number, at: (v: number) => boolean) => {
    let hits = 0;
    for (let v = from; v <= to; v++) if (at(v)) hits++;
    return hits / (to - from + 1);
  };
  let best: Rect | null = null;
  for (const l of edges(px, -1, width, true))
    for (const r of edges(px, 1, width, true))
      for (const t of edges(py, -1, height, false))
        for (const b of edges(py, 1, height, false)) {
          if (r - l < minRun || b - t < minRun) continue;
          if (best && (r - l) * (b - t) >= best.width * best.height) continue;
          const closed = [
            coverage(l, r, (x) => blue(x, t)), coverage(l, r, (x) => blue(x, b)),
            coverage(t, b, (y) => blue(l, y)), coverage(t, b, (y) => blue(r, y)),
          ].every((c) => c > 0.9);
          if (closed) best = { x: l, y: t, width: r - l, height: b - t };
        }
  if (!best) return null;
  // Step inside the outline and its 8 px corner handles.
  const inset = Math.round(4 * dpr);
  return { x: best.x + inset, y: best.y + inset, width: best.width + 1 - inset * 2, height: best.height + 1 - inset * 2 };
}
