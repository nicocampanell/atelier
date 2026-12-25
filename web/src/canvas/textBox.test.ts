import { describe, expect, it } from 'vitest';
import type { BoardItem, Reference } from '../types';
import { fitTextItem, measureText, minTextWidth, resizeText, syncTextItems, textFontSize } from './textBox';

// No DOM here, so these run on the deterministic fallback metrics.
const ref: Reference = { id: 'u-t', kind: 'note', title: '', source: 'Note', tags: [], color: '#000000', textStyle: 'medium', body: 'Helloo world it', w: 160, h: 36 };
const item: BoardItem = { id: 'a', refId: 'u-t', x: 100, y: 50, w: 320, h: 72, z: 1 };
const get = () => ref;

describe('textFontSize', () => {
  it('defaults to the old preset scaled by item width', () => expect(textFontSize(item, ref)).toBe(48));
  it('is a property of the item once set, independent of width', () => expect(textFontSize({ ...item, fontSize: 16, w: 999 }, ref)).toBe(16));
});

describe('measureText', () => {
  it('grows in height as the width shrinks', () => {
    expect(measureText(ref.body!, 24, 80).h).toBeGreaterThan(measureText(ref.body!, 24, 400).h);
  });
  it('includes the padding around one line', () => expect(measureText('Hi', 20, 200).h).toBe(20 * 1.2 + 20));
  it('hugs short text and wraps at 320', () => {
    expect(measureText('Hi', 24, null).w).toBeLessThan(80);
    const long = measureText('word '.repeat(40).trim(), 24, null);
    expect(long.w).toBeLessThanOrEqual(320);
    expect(long.h).toBeGreaterThan(measureText('word', 24, null).h);
  });
  it('counts a trailing newline as a line', () => expect(measureText('a\n', 20, 200).h).toBe(2 * 24 + 20));
});

describe('resizeText', () => {
  const o = { x: 100, y: 50, w: 300, h: measureText(ref.body!, 24, 300).h };
  it('changes width only, the dragged side following the pointer', () => {
    const br = resizeText(o, 'br', -200, ref.body!, 24);
    expect(br).toMatchObject({ x: 100, y: 50, w: 100, h: measureText(ref.body!, 24, 100).h });
    expect(br.h).toBeGreaterThan(o.h);
  });
  it('keeps the right edge for left corners and the bottom edge for top corners', () => {
    const tl = resizeText(o, 'tl', 200, ref.body!, 24);
    expect(tl.x + tl.w).toBe(400);
    expect(tl.y + tl.h).toBeCloseTo(o.y + o.h);
  });
  it('stops at the longest word, capped at 48', () => {
    expect(resizeText(o, 'br', -1000, ref.body!, 24).w).toBe(48);
    expect(minTextWidth('a', 10)).toBeLessThan(48);
  });
});

describe('fitTextItem', () => {
  it('migrates an old item once, keeping glyphs where they were and pinning the font', () => {
    const next = fitTextItem(item, ref);
    expect(next).toMatchObject({ fontSize: 48, x: 88, y: 40, w: 344, h: measureText(ref.body!, 48, 344).h });
    expect(fitTextItem(next, ref)).toBe(next);
  });
  it('corrects height when the body changes', () => {
    const a = fitTextItem({ ...item, fontSize: 24 }, ref);
    const b = fitTextItem(a, { ...ref, body: 'one\ntwo\nthree\nfour' });
    expect(b.h).toBe(4 * 24 * 1.2 + 20);
    expect(b.w).toBe(a.w);
  });
  it('hugs width while the item has no width of its own', () => {
    const a = fitTextItem({ ...item, fontSize: 24, autoWidth: true }, { ...ref, body: 'Hi' });
    expect(a.w).toBe(measureText('Hi', 24, null).w);
  });
  it('leaves other references alone', () => expect(fitTextItem(item, { ...ref, textStyle: undefined })).toBe(item));
});

describe('syncTextItems', () => {
  const fitted = [fitTextItem(item, ref)];
  it('returns the same list when nothing changes', () => expect(syncTextItems(fitted, get)).toBe(fitted));
  it('applies a size preset to every item of the reference and refits', () => {
    const two = [fitted[0], { ...fitted[0], id: 'b' }];
    const next = syncTextItems(two, get, { type: 'size', refId: 'u-t', size: 16 });
    expect(next.map((i) => i.fontSize)).toEqual([16, 16]);
    expect(next[0].h).toBe(measureText(ref.body!, 16, next[0].w).h);
  });
  it('drops the items of a removed text', () => expect(syncTextItems(fitted, get, { type: 'remove', refId: 'u-t' })).toEqual([]));
});
