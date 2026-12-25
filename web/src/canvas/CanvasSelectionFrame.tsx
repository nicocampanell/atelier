import { useEffect, useState, type KeyboardEvent, type PointerEvent } from 'react';
import type { Corner } from '../state/board';
import type { TileBox } from './geometry';
import { cornerArcs } from './cornerArcs';
import type { CameraApi } from './useCamera';

const corners = { tl: 'top left', tr: 'top right', bl: 'bottom left', br: 'bottom right' } as const;

// Arcs are concentric with these: --card-radius, and the text hairline in add.css.
const CARD_RADIUS = 14;
const TEXT_RADIUS = 10;

const radiusOf = (box: { kind?: TileBox['kind'] }) => (box.kind === 'text' || box.kind === 'ink' ? TEXT_RADIUS : CARD_RADIUS);

function unionOf(boxes: TileBox[]) {
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  return { x, y, w: Math.max(...boxes.map((b) => b.x + b.w)) - x, h: Math.max(...boxes.map((b) => b.y + b.h)) - y };
}

interface Props {
  camera: CameraApi;
  /** The selected tiles; arcs wrap their union. */
  selected: TileBox[];
  /** A tile under the pointer that is not selected. */
  hovered: TileBox | null;
  /** Screen px of hit area around each corner. */
  coarse?: boolean;
  onPointerDown(event: PointerEvent<HTMLElement>): void;
  onPointerMove(event: PointerEvent<HTMLElement>): void;
  onPointerUp(event: PointerEvent<HTMLElement>): void;
  onKeyDown(event: KeyboardEvent<HTMLButtonElement>, corner: Corner): void;
}

/** The one overlay above the cards: corner arcs and resize grips. */
export function CanvasSelectionFrame({ camera, selected, hovered, coarse, onPointerDown, onPointerMove, onPointerUp, onKeyDown }: Props) {
  const [zoom, setZoom] = useState(() => camera.get().zoom);
  useEffect(() => {
    const sync = () => setZoom(camera.get().zoom);
    sync();
    return camera.subscribe(sync);
  }, [camera]);
  const s = 1 / zoom;
  const box = selected.length ? unionOf(selected) : null;
  const radius = selected.length === 1 ? radiusOf(selected[0]) : CARD_RADIUS;
  // The grip hangs outward from the card corner and reaches only a little way in, so small text stays draggable.
  const size = (coarse ? 40 : 24) * s;
  const inward = (coarse ? 10 : 8) * s;

  return (
    <div className="canvas-overlay">
      <svg className="canvas-overlay__svg" aria-hidden="true">
        {hovered && <path className="corner-arcs corner-arcs--hover" d={cornerArcs(hovered, zoom, radiusOf(hovered))} strokeWidth={2 * s} />}
        {box && <path className="corner-arcs" d={cornerArcs(box, zoom, radius)} strokeWidth={3 * s} />}
      </svg>
      {box && (
        <div role="group" aria-label="Resize selection" data-canvas-selection="">
          {(Object.keys(corners) as Corner[]).map((corner) => (
            <button key={corner} type="button" aria-label={`Resize from ${corners[corner]}. Use arrow keys.`}
              className={`selection-handle selection-handle--${corner}`} data-corner={corner}
              style={{
                left: corner[1] === 'l' ? box.x + inward - size : box.x + box.w - inward,
                top: corner[0] === 't' ? box.y + inward - size : box.y + box.h - inward,
                width: size,
                height: size,
              }}
              onKeyDown={(event) => onKeyDown(event, corner)}
              onPointerDown={onPointerDown} onPointerMove={onPointerMove}
              onPointerUp={onPointerUp} onPointerCancel={onPointerUp} onLostPointerCapture={onPointerUp} />
          ))}
        </div>
      )}
    </div>
  );
}
