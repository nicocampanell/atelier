/** The dock settle: a critically damped spring, matched to the reference recording, and the glyph glide. */

export const SETTLE_MS = 300;
const OMEGA = 25; // 1/s

const spring = (ms: number) => 1 - (1 + (OMEGA * ms) / 1000) * Math.exp((-OMEGA * ms) / 1000);

/** Progress 0..1 at `ms`, normalised to end exactly at 1. */
export const settleProgress = (ms: number) => spring(ms) / spring(SETTLE_MS);

const STEPS = 30;
export const SPRING_LINEAR = `linear(${Array.from({ length: STEPS + 1 }, (_, i) => +settleProgress((i * SETTLE_MS) / STEPS).toFixed(4)).join(', ')})`;
/** The closest cubic-bezier (within 2 points), for engines without linear(). */
const SPRING_BEZIER = 'cubic-bezier(0.3, 0.38, 0.1, 1)';

export const settleEasing = () =>
  typeof CSS !== 'undefined' && CSS.supports?.('animation-timing-function', 'linear(0, 1)') ? SPRING_LINEAR : SPRING_BEZIER;

type Point = { x: number; y: number };

/** Where each word of `el`'s single text node sits, in the element's own px. Null where there is no layout. */
function wordPoints(el: HTMLElement, words: [number, number][]): Point[] | null {
  const node = el.firstChild;
  if (!node) return null;
  const range = document.createRange();
  const box = el.getBoundingClientRect();
  const scale = el.offsetWidth ? box.width / el.offsetWidth : 0;
  if (!scale || !range.getClientRects) return null;
  return words.map(([from, to]) => {
    range.setStart(node, from);
    range.setEnd(node, to);
    const r = range.getClientRects()[0];
    return r ? { x: (r.left - box.left) / scale, y: (r.top - box.top) / scale } : { x: 0, y: 0 };
  });
}

const wordsOf = (text: string): [number, number][] => [...text.matchAll(/\S+/g)].map((m) => [m.index, m.index + m[0].length]);

/**
 * Text that turns centred as it docks would jump sideways, since alignment cannot be interpolated. Call before the
 * new layout is committed; the returned function glides a throwaway copy of the words from where they were to
 * where they will be, while the real glyphs stay invisible.
 */
export function prepareGlide(block: HTMLElement, end: { w: number; h: number }, align: 'center') {
  const real = block.querySelector<HTMLElement>('.block__free-text');
  const text = real?.textContent;
  if (!real || !text) return null;
  const words = wordsOf(text);
  const before = wordPoints(real, words);
  if (!before) return null;
  return (options: KeyframeAnimationOptions, start: number) => {
    const ghost = real.cloneNode() as HTMLElement;
    ghost.setAttribute('aria-hidden', 'true');
    Object.assign(ghost.style, { right: 'auto', bottom: 'auto', width: `${end.w}px`, height: `${end.h}px`, textAlign: align, boxShadow: 'none', pointerEvents: 'none' });
    let at = 0;
    const spans = words.map(([from, to]) => {
      const span = document.createElement('span');
      span.textContent = text.slice(from, to);
      span.style.position = 'relative';
      ghost.append(text.slice(at, from), span);
      at = to;
      return span;
    });
    ghost.append(text.slice(at));
    block.append(ghost);
    const origin = ghost.getBoundingClientRect();
    const scale = origin.width / ghost.offsetWidth;
    spans.forEach((span, i) => {
      const r = span.getClientRects()[0];
      if (!r) return;
      const dx = before[i].x - (r.left - origin.left) / scale;
      const dy = before[i].y - (r.top - origin.top) / scale;
      span.animate([{ left: `${dx}px`, top: `${dy}px` }, { left: '0px', top: '0px' }], options).startTime = start;
    });
    const hide = real.animate([{ color: 'transparent' }, { color: 'transparent' }], options);
    hide.startTime = start;
    const done = () => ghost.remove();
    hide.onfinish = done;
    hide.oncancel = done;
    return hide;
  };
}
