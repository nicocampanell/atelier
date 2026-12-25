import { useCallback, useLayoutEffect, useEffect, useRef } from 'react';
import { AlignCenter, Copy, Plus, Trash2 } from 'lucide-react';
import type { BoardItem } from '../types';
import { refsInternal, useReference } from '../refs/store';
import type { CameraApi } from './useCamera';
import { ColorSwatch } from './ColorSwatch';
import { FRAME_PAD } from './frame';
import { chooseMenuSide, menuClear, menuFits, menuRect, type MenuSide } from './menuPlacement';
import { TEXT_SIZES, emitTextEvent, textFontSize } from './textBox';
import '../add/add.css';
import './tools.css';

interface Props {
  camera: CameraApi;
  /** The selected items (non-empty). */
  items: BoardItem[];
  /** Everything on the canvas, so the menu can keep off other tiles. */
  tiles: BoardItem[];
  onAlign(itemId: string, textAlign: 'left' | 'center'): void;
  /** Search results only: add the selection to the board. */
  onAddToBoard?: () => void;
  onDuplicate(): void;
  onDelete(): void;
}

/** Floating glass toolbar that tracks the selection's screen bounding box. */
export function SelectionMenu({ camera, items, tiles, onAlign, onAddToBoard, onDuplicate, onDelete }: Props) {
  const selectedRef = useReference(items.length === 1 ? items[0].refId : '');
  const ref = useRef<HTMLDivElement>(null);
  const itemsRef = useRef(items);
  const tilesRef = useRef(tiles);
  /** Keep the chosen side while it remains clear and inside the frame. */
  const side = useRef<MenuSide | null>(null);

  const place = useCallback(() => {
    const el = ref.current;
    const frame = camera.frameRef.current;
    if (!el || !frame) return;
    const cam = camera.get();
    const list = itemsRef.current;
    const onScreen = ({ x, y, w, h }: BoardItem, pad = 0) =>
      ({ x: (x - pad) * cam.zoom + cam.x, y: (y - pad) * cam.zoom + cam.y, w: (w + pad * 2) * cam.zoom, h: (h + pad * 2) * cam.zoom });
    const boxes = list.map((i) => onScreen(i, FRAME_PAD));
    const x = Math.min(...boxes.map((b) => b.x));
    const y = Math.min(...boxes.map((b) => b.y));
    const selection = { x, y, w: Math.max(...boxes.map((b) => b.x + b.w)) - x, h: Math.max(...boxes.map((b) => b.y + b.h)) - y };
    const menu = { w: el.offsetWidth, h: el.offsetHeight };
    const view = { w: frame.clientWidth, h: frame.clientHeight };
    const chosen = new Set(list.map((i) => i.id));
    const neighbors = tilesRef.current.filter((t) => !chosen.has(t.id)).map((t) => onScreen(t));
    if (!side.current || !menuFits(side.current, selection, menu, view) || !menuClear(side.current, selection, menu, view, neighbors)) {
      side.current = chooseMenuSide(selection, menu, view, neighbors);
    }
    const at = menuRect(side.current, selection, menu, view);
    el.style.transform = `translate3d(${Math.round(at.x)}px, ${Math.round(at.y)}px, 0)`;
  }, [camera]);

  useLayoutEffect(() => {
    itemsRef.current = items;
    tilesRef.current = tiles;
    side.current = null;
    place();
  }, [items, tiles, place]);

  useEffect(() => camera.subscribe(place), [camera, place]);

  return (
    <div ref={ref} className="selection-menu glass" data-chrome role="toolbar" aria-label="Selection actions">
      {selectedRef?.ink && (
        <ColorSwatch small color={selectedRef.ink.color} onChange={(color) => refsInternal.update(selectedRef.id, { ink: { ...selectedRef.ink!, color }, sync: 'local' })} />
      )}
      {selectedRef?.textStyle && (['small', 'medium', 'large'] as const).map((size) => (
        <button key={size} type="button" className="icon-btn" aria-label={`${size} text`} title={`${size} text`} aria-pressed={Math.round(textFontSize(items[0], selectedRef)) === TEXT_SIZES[size]} onClick={() => {
          refsInternal.update(selectedRef.id, { textStyle: size });
          emitTextEvent({ type: 'size', refId: selectedRef.id, size: TEXT_SIZES[size] });
        }}>
          <span aria-hidden="true" style={{ fontSize: size === 'small' ? 12 : size === 'medium' ? 16 : 20 }}>A</span>
        </button>
      ))}
      {selectedRef?.textStyle && (
        <button type="button" className="icon-btn" aria-label="Center text" title="Center text" aria-pressed={items[0].textAlign === 'center'} onClick={() => onAlign(items[0].id, items[0].textAlign === 'center' ? 'left' : 'center')}>
          <AlignCenter size={16} strokeWidth={1.75} />
        </button>
      )}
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
