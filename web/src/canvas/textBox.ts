// Geometry of freestanding text. The box is always as tall as its wrapped content; font size
// belongs to the board item and never follows the width. CSS twin: `.text-box` in add/add.css.

import type { BoardItem, Reference } from '../types';
import type { Corner } from '../state/board';

export const TEXT_PAD_X = 12, TEXT_PAD_Y = 10;
export const TEXT_SIZES = { small: 16, medium: 24, large: 36 } as const;
export const TEXT_HUG_MAX = 320;
const LINE_HEIGHT = 1.2;

type Box = { x: number; y: number; w: number; h: number };
type Size = { w: number; h: number };

/** What the box shows: a placeholder when empty, and a last line that ends in a newline still takes room. */
export const displayText = (body: string) => (body ? (body.endsWith('\n') ? `${body}\u200b` : body) : 'Text');

/** Items saved before `fontSize` existed scaled their preset with their width. */
export const textFontSize = (item: BoardItem, ref: Reference): number =>
  item.fontSize ?? TEXT_SIZES[ref.textStyle ?? 'medium'] * (item.w / ref.w);

const cache = new Map<string, Size>();
let probe: HTMLDivElement | null = null;

/** The browser's own layout of the display class. Null where there is no layout (jsdom, node). */
function measureDom(text: string, fontSize: number, width: number | null): Size | null {
  if (typeof document === 'undefined' || !document.body) return null;
  if (!probe?.isConnected) {
    probe = document.createElement('div');
    probe.className = 'text-box text-measure';
    probe.setAttribute('aria-hidden', 'true');
    document.body.appendChild(probe);
  }
  probe.style.fontSize = `${fontSize}px`;
  probe.style.width = width === null ? 'max-content' : `${width}px`;
  probe.style.maxWidth = width === null ? `${TEXT_HUG_MAX}px` : 'none';
  probe.textContent = text;
  const rect = probe.getBoundingClientRect();
  return rect.height ? { w: width ?? Math.ceil(rect.width), h: rect.height } : null;
}

/** Deterministic stand-in: every glyph is 0.55em, words wrap greedily and long words break. */
function estimate(text: string, fontSize: number, width: number | null): Size {
  const char = fontSize * 0.55;
  const outer = width ?? Math.min(TEXT_HUG_MAX, Math.ceil(Math.max(...text.split('\n').map((l) => l.length)) * char) + TEXT_PAD_X * 2);
  const perLine = Math.max(1, Math.floor((outer - TEXT_PAD_X * 2) / char + 1e-6));
  let lines = 0;
  for (const paragraph of text.split('\n')) {
    let used = 0;
    lines += 1;
    for (const word of paragraph.split(' ')) {
      if (used && used + 1 + word.length <= perLine) {
        used += 1 + word.length;
        continue;
      }
      if (used) lines += 1;
      lines += Math.max(0, Math.ceil(word.length / perLine) - 1);
      used = word.length % perLine || (word.length ? perLine : 0);
    }
  }
  return { w: outer, h: lines * fontSize * LINE_HEIGHT + TEXT_PAD_Y * 2 };
}

/** Outer box of `body` at `width` (padding included). A null width hugs the content, up to 320. */
export function measureText(body: string, fontSize: number, width: number | null): Size {
  const text = displayText(body);
  const key = `${fontSize}|${width}|${text}`;
  let size = cache.get(key);
  if (!size) {
    size = measureDom(text, fontSize, width) ?? estimate(text, fontSize, width);
    if (cache.size > 2000) cache.clear();
    cache.set(key, size);
  }
  return { ...size };
}

/** A box may get as narrow as its longest word, but never has to stay wider than 48. */
export function minTextWidth(body: string, fontSize: number): number {
  const longest = displayText(body).split(/\s+/).reduce((a, b) => (b.length > a.length ? b : a), '');
  return Math.min(48, measureText(longest, fontSize, null).w);
}

/**
 * A corner drag changes the width only. The dragged side follows the pointer; the top edge stays
 * for bottom corners and the bottom edge for top corners. `o` and `dx` are from the gesture start.
 * The caller keeps the font by writing `fontSize` unchanged.
 */
export function resizeText(o: Box, corner: Corner, dx: number, body: string, fontSize: number): Box {
  const right = corner[1] === 'r';
  const w = Math.max(minTextWidth(body, fontSize), o.w + (right ? dx : -dx));
  const h = measureText(body, fontSize, w).h;
  return { x: right ? o.x : o.x + o.w - w, y: corner[0] === 'b' ? o.y : o.y + o.h - h, w, h };
}

/** The item as its text requires it; the same object when nothing has to change. */
export function fitTextItem(item: BoardItem, ref: Reference | undefined): BoardItem {
  if (!ref?.textStyle) return item;
  const body = ref.body ?? '';
  const fontSize = textFontSize(item, ref);
  // One-time migration: grow the old unpadded box around its glyphs, so wrapping and position hold.
  const box = item.fontSize === undefined
    ? { x: item.x - TEXT_PAD_X, y: item.y - TEXT_PAD_Y, w: item.w + TEXT_PAD_X * 2 }
    : { x: item.x, y: item.y, w: item.w };
  const size = measureText(body, fontSize, item.autoWidth ? null : box.w);
  const same = item.fontSize !== undefined && Math.abs(size.w - item.w) < 0.5 && Math.abs(size.h - item.h) < 0.5;
  return same ? item : { ...item, ...box, w: size.w, h: size.h, fontSize };
}

export type TextEvent =
  /** S / M / L was chosen. */
  | { type: 'size'; refId: string; size: number }
  /** An emptied text was committed: its boxes go. */
  | { type: 'remove'; refId: string; itemId?: string };

const listeners = new Set<(event: TextEvent) => void>();
export const emitTextEvent = (event: TextEvent) => listeners.forEach((l) => l(event));

/** Calls back on text events and whenever loaded fonts may have changed every measurement. */
export function subscribeText(listener: (event?: TextEvent) => void): () => void {
  listeners.add(listener);
  const fonts = typeof document === 'undefined' ? undefined : document.fonts;
  const refit = () => {
    cache.clear();
    listener();
  };
  let alive = true;
  void fonts?.ready.then(() => alive && refit());
  fonts?.addEventListener?.('loadingdone', refit);
  return () => {
    alive = false;
    listeners.delete(listener);
    fonts?.removeEventListener?.('loadingdone', refit);
  };
}

/** Applies an event (if any) and refits every text item. Returns the same list when nothing changes. */
export function syncTextItems(items: BoardItem[], getRef: (id: string) => Reference | undefined, event?: TextEvent): BoardItem[] {
  let changed = false;
  const next: BoardItem[] = [];
  for (const item of items) {
    if (event?.type === 'remove' && item.refId === event.refId && (!event.itemId || item.id === event.itemId)) {
      changed = true;
      continue;
    }
    const sized = event?.type === 'size' && item.refId === event.refId && item.fontSize !== event.size
      // An unmigrated item is fitted first so it keeps the padded position.
      ? { ...fitTextItem(item, getRef(item.refId)), fontSize: event.size }
      : item;
    const fitted = fitTextItem(sized, getRef(item.refId));
    changed ||= fitted !== item;
    next.push(fitted);
  }
  return changed ? next : items;
}
