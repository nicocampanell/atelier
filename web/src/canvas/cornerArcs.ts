/** Screen px between a card and its selection arcs. */
export const ARC_OFFSET = 7;

/**
 * The four selection arcs around a card box, as one SVG path in world coordinates. They sit ARC_OFFSET screen
 * px outside the card, concentric with its corner, and shrink on tiny tiles so neighbouring arcs never touch.
 */
export function cornerArcs(box: { x: number; y: number; w: number; h: number }, zoom: number, cardRadius: number): string {
  const s = 1 / zoom;
  const off = ARC_OFFSET * s;
  const x0 = box.x - off;
  const y0 = box.y - off;
  const x1 = box.x + box.w + off;
  const y1 = box.y + box.h + off;
  // Room between two arcs: the two round caps (3px) plus 2px of daylight.
  const half = (Math.min(x1 - x0, y1 - y0) - 5 * s) / 2;
  const r = Math.min(cardRadius + off, half);
  const t = Math.max(0, Math.min(4 * s, half - r));
  return [
    `M${x0} ${y0 + r + t}v${-t}A${r} ${r} 0 0 1 ${x0 + r} ${y0}h${t}`,
    `M${x1 - r - t} ${y0}h${t}A${r} ${r} 0 0 1 ${x1} ${y0 + r}v${t}`,
    `M${x1} ${y1 - r - t}v${t}A${r} ${r} 0 0 1 ${x1 - r} ${y1}h${-t}`,
    `M${x0 + r + t} ${y1}h${-t}A${r} ${r} 0 0 1 ${x0} ${y1 - r}v${-t}`,
  ].join('');
}
