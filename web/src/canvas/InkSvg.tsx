import { memo, useMemo } from 'react';
import { inkCenterline, inkColor, inkPath, type Ink } from './ink';

interface Props {
  ink: Ink;
  /** Natural size the points live in; the SVG stretches to its box. */
  w: number;
  h: number;
  /** Let the line itself (not its box) take clicks. */
  interactive?: boolean;
}

export const InkSvg = memo(function InkSvg({ ink, w, h, interactive }: Props) {
  const d = useMemo(() => inkPath(ink), [ink]);
  const line = useMemo(() => (interactive ? inkCenterline(ink) : ''), [ink, interactive]);
  return (
    <svg className="ink" viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
      <path d={d} fill={inkColor(ink.color)} />
      {interactive && <path className="ink__hit" d={line} strokeWidth={ink.size + 12} />}
    </svg>
  );
});
