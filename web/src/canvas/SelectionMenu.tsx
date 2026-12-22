import { useCallback, useLayoutEffect, useEffect, useRef } from 'react';
import { Copy, Plus, Trash2 } from 'lucide-react';
import type { BoardItem } from '../types';
import { refsInternal, useReference } from '../refs/store';
import type { CameraApi } from './useCamera';
import { ColorSwatch } from './ColorSwatch';
import { FRAME_PAD } from './surfaceBridge';
import '../add/add.css';
import './tools.css';

interface Props {
  camera: CameraApi;
  /** The selected items (non-empty). */
  items: BoardItem[];
  /** Search results only: add the selection to the board. */
  onAddToBoard?: () => void;
  onDuplicate(): void;
  onDelete(): void;
}

const GAP = 12;
const MARGIN = 8;

/** Floating glass toolbar that tracks the selection's screen bounding box. */
export function SelectionMenu({ camera, items, onAddToBoard, onDuplicate, onDelete }: Props) {
  const selectedRef = useReference(items.length === 1 ? items[0].refId : '');
  const ref = useRef<HTMLDivElement>(null);
  const itemsRef = useRef(items);

  const place = useCallback(() => {
    const el = ref.current;
    const frame = camera.frameRef.current;
    if (!el || !frame) return;
    const cam = camera.get();
    const list = itemsRef.current;
    const minX = (Math.min(...list.map((i) => i.x)) - FRAME_PAD) * cam.zoom + cam.x;
    const maxX = (Math.max(...list.map((i) => i.x + i.w)) + FRAME_PAD) * cam.zoom + cam.x;
    const minY = (Math.min(...list.map((i) => i.y)) - FRAME_PAD) * cam.zoom + cam.y;
    const maxY = (Math.max(...list.map((i) => i.y + i.h)) + FRAME_PAD) * cam.zoom + cam.y;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    let top = minY - GAP - h;
    if (top < MARGIN) top = maxY + GAP; // no room above: sit below the selection
    top = Math.min(Math.max(top, MARGIN), frame.clientHeight - h - MARGIN);
    const left = Math.min(Math.max((minX + maxX) / 2 - w / 2, MARGIN), frame.clientWidth - w - MARGIN);
    el.style.transform = `translate3d(${Math.round(left)}px, ${Math.round(top)}px, 0)`;
  }, [camera]);

  useLayoutEffect(() => {
    itemsRef.current = items;
    place();
  }, [items, place]);

  useEffect(() => camera.subscribe(place), [camera, place]);

  return (
    <div ref={ref} className="selection-menu glass" data-chrome role="toolbar" aria-label="Selection actions">
      {selectedRef?.ink && (
        <ColorSwatch small color={selectedRef.ink.color} onChange={(color) => refsInternal.update(selectedRef.id, { ink: { ...selectedRef.ink!, color }, sync: 'local' })} />
      )}
      {selectedRef?.textStyle && (['small', 'medium', 'large'] as const).map((size) => (
        <button key={size} type="button" className="icon-btn" aria-label={`${size} text`} title={`${size} text`} aria-pressed={selectedRef.textStyle === size} onClick={() => refsInternal.update(selectedRef.id, { textStyle: size })}>
          <span aria-hidden="true" style={{ fontSize: size === 'small' ? 12 : size === 'medium' ? 16 : 20 }}>A</span>
        </button>
      ))}
      {onAddToBoard && (
        <button type="button" className="icon-btn" aria-label="Add to board" title="Add to board" onClick={onAddToBoard}>
          <Plus size={16} strokeWidth={1.75} />
        </button>
      )}
      <button type="button" className="icon-btn" aria-label="Duplicate" title="Duplicate" onClick={onDuplicate}>
        <Copy size={16} strokeWidth={1.75} />
      </button>
      <button type="button" className="icon-btn" aria-label="Delete" title="Delete" onClick={onDelete}>
        <Trash2 size={16} strokeWidth={1.75} />
      </button>
    </div>
  );
}
