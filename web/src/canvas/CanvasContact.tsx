import { useId } from 'react';
import { OUTLINE_PAD } from './geometry';
import { bulgedOutline, outlinePath, type Group } from './outline';

/** Blur then re-sharpen the alpha so near shapes run together, and keep only the rim. All in screen px. */
function LiquidOutline({ boxes, zoom }: { boxes: Group['boxes']; zoom: number }) {
  const id = useId();
  const px = 1 / zoom;
  const x = Math.min(...boxes.map(b => b.x)) - 2 * OUTLINE_PAD - 24 * px;
  const y = Math.min(...boxes.map(b => b.y)) - 2 * OUTLINE_PAD - 24 * px;
  const width = Math.max(...boxes.map(b => b.x + b.w)) + 2 * OUTLINE_PAD + 24 * px - x;
  const height = Math.max(...boxes.map(b => b.y + b.h)) + 2 * OUTLINE_PAD + 24 * px - y;
  return (
    <g className="liquid-outline">
      <filter id={id} filterUnits="userSpaceOnUse" x={x} y={y} width={width} height={height} colorInterpolationFilters="sRGB">
        <feGaussianBlur in="SourceGraphic" stdDeviation={4 * px} />
        <feColorMatrix type="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 18 -7" result="goo" />
        <feMorphology in="goo" operator="erode" radius={px} result="inside" />
        <feComposite in="goo" in2="inside" operator="out" />
      </filter>
      <g filter={`url(#${id})`}>
        {boxes.map(b => <path key={b.id} d={bulgedOutline(b, boxes, 2 * OUTLINE_PAD + 24 * px)} />)}
      </g>
    </g>
  );
}

/**
 * Resting groups share one path. A path each makes Chromium composite every
 * non-scaling stroke separately, at hundreds of ms a frame on a few hundred cards.
 */
export function CanvasContact({ groups, zoom }: { groups: readonly Group[]; zoom: number }) {
  return (
    <svg className="group-outlines" aria-hidden="true">
      {groups.map(group => group.liquid && <LiquidOutline key={group.id} boxes={group.boxes} zoom={zoom} />)}
      <path className="group-outline" d={groups.map(group => group.liquid ? '' : outlinePath(group.boxes)).join('')} />
    </svg>
  );
}
