import { expect, it } from 'vitest';
import { resizeFromCorner, minResize } from '../state/board';
import { buildDrawing, inkFromText, inkToText, MAX_NUMBERS, parseInk, strokePath, thin, worldStrokes, type Pen } from './ink';

const pen: Pen = { color: '#e5484d', size: 8, style: 'rough' };
const line = Array.from({ length: 40 }, (_, i) => [100 + i * 5, 200]).flat();

it('keeps a drawing in place through bounds, text and back', () => {
  const d = buildDrawing([line], pen);
  expect(d.x).toBeLessThan(100);
  expect(d.x + d.w).toBeGreaterThan(295);
  expect(worldStrokes(d)[0][0]).toBeCloseTo(100, 0);
  expect(inkFromText(inkToText(d.ink, d.w, d.h))).toEqual({ ink: d.ink, w: d.w, h: d.h });
});

it('rejects ink it cannot draw', () => {
  const ok = { ...pen, strokes: [[0, 0, 1, 1]] };
  expect(parseInk(ok)).toEqual(ok);
  for (const bad of [null, {}, { ...ok, strokes: [] }, { ...ok, strokes: [[1]] }, { ...ok, strokes: [[0, NaN]] }, { ...ok, size: 900 }, { ...ok, color: 'url(x)' }, { ...ok, style: 'neon' }, { ...ok, strokes: [Array(MAX_NUMBERS + 2).fill(1)] }])
    expect(parseInk(bad)).toBeNull();
  expect(inkFromText('not json')).toBeNull();
  expect(inkFromText(null)).toBeNull();
});

it('draws a closed, finite outline for dots and strokes in every style', () => {
  for (const style of ['rough', 'smooth', 'tapered'] as const)
    for (const s of [[5, 5], [5, 5, 5, 5], line]) {
      const d = strokePath(s, { size: 8, style });
      expect(d).toMatch(/^M.*Z$/);
      expect(d).not.toMatch(/NaN|Infinity/);
    }
});

it('keeps the finished part of a rough stroke still while it grows', () => {
  const head = (s: number[]) => strokePath(s, pen).split('Q').slice(2, 20).join('Q');
  expect(head(line.slice(0, 60))).toBe(head(line));
});

it('thins an endless stroke but keeps its end', () => {
  const s = Array.from({ length: MAX_NUMBERS }, (_, i) => i);
  const t = thin(s);
  expect(t.length).toBeLessThanOrEqual(MAX_NUMBERS / 2 + 2);
  expect(t.slice(-2)).toEqual(s.slice(-2));
});

it('resizes a flat line without it jumping in size', () => {
  const flat = { x: 0, y: 0, w: 400, h: 10 };
  expect(resizeFromCorner(flat, 'br', 1, 0, minResize(flat, true)).w).toBeCloseTo(401, 0);
});
