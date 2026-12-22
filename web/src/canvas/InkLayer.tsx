import { useEffect, useRef, type PointerEvent } from 'react';
import type { Board } from '../state/board';
import { uid } from '../state/board';
import { refsInternal, refsStore } from '../refs/store';
import { isTypingTarget, type CameraApi } from './useCamera';
import { buildDrawing, inkColor, inkRefId, MAX_NUMBERS, strokePath, thin, worldStrokes, type Drawing, type Pen } from './ink';

/** Strokes this close together in time and space join one drawing, so a written word moves as one piece. */
const GROUP_MS = 1200;
const GROUP_PX = 80;

interface Entry extends Drawing {
  itemId: string;
  pen: Pen;
  /** When the pen was lifted. */
  at: number;
  /** The drawing before this stroke joined it; null when the stroke started it. */
  prev: Drawing | null;
}

const samePen = (a: Pen, b: Pen) => a.color === b.color && a.size === b.size && a.style === b.style;

/**
 * Draw mode: covers the canvas, shows the stroke under the pen without re-rendering React, and saves it
 * as a board item on release. Undo covers the strokes made since the mode was entered.
 */
export function InkLayer({ camera, board, pen }: { camera: CameraApi; board: Board; pen: Pen }) {
  const boardRef = useRef(board);
  const penRef = useRef(pen);
  useEffect(() => {
    boardRef.current = board;
    penRef.current = pen;
  });
  const group = useRef<SVGGElement>(null);
  const path = useRef<SVGPathElement>(null);
  const stroke = useRef<{ id: number; start: number; pen: Pen; pts: number[] } | null>(null);
  const history = useRef<Entry[]>([]);

  useEffect(() => {
    const place = () => {
      const { x, y, zoom } = camera.get();
      group.current?.setAttribute('transform', `translate(${x} ${y}) scale(${zoom})`);
    };
    place();
    return camera.subscribe(place);
  }, [camera]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'z' || isTypingTarget(e.target)) return;
      e.preventDefault();
      const last = history.current.pop();
      if (!last) return;
      const refId = inkRefId(last.itemId);
      if (last.prev) {
        const { x, y, w, h, ink } = last.prev;
        refsInternal.update(refId, { ink, w, h, sync: 'local' });
        boardRef.current.resize({ [last.itemId]: { x, y, w, h } });
      } else {
        boardRef.current.remove([last.itemId]);
        refsInternal.purge(refId);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const save = (pts: number[], pen: Pen, start: number) => {
    const b = boardRef.current;
    const now = performance.now();
    const last = history.current.at(-1);
    const fresh = buildDrawing([pts], pen);
    const gap = GROUP_PX / camera.get().zoom;
    const joins =
      last && start - last.at < GROUP_MS && samePen(last.pen, pen) &&
      last.ink.strokes.reduce((n, s) => n + s.length, pts.length) <= MAX_NUMBERS &&
      fresh.x < last.x + last.w + gap && fresh.x + fresh.w > last.x - gap && fresh.y < last.y + last.h + gap && fresh.y + fresh.h > last.y - gap;
    if (joins) {
      const prev: Drawing = { x: last.x, y: last.y, w: last.w, h: last.h, ink: last.ink };
      const next = buildDrawing([...worldStrokes(prev), pts], pen);
      const { x, y, w, h, ink } = next;
      refsInternal.update(inkRefId(last.itemId), { ink, w, h, sync: 'local' });
      b.resize({ [last.itemId]: { x, y, w, h } });
      history.current.push({ ...next, itemId: last.itemId, pen, at: now, prev });
      return;
    }
    const itemId = uid();
    const refId = inkRefId(itemId);
    const { x, y, w, h, ink } = fresh;
    refsInternal.add({ id: refId, kind: 'note', title: 'Drawing', source: 'Drawing', tags: [], color: '#e9e6e0', ink, w, h, status: 'ready', sync: 'local' });
    if (!refsStore.has(refId)) return;
    b.append([{ id: itemId, refId, x, y, w, h, z: 0 }]);
    b.select([], false);
    history.current.push({ ...fresh, itemId, pen, at: now, prev: null });
  };

  const render = () => {
    const s = stroke.current;
    path.current?.setAttribute('d', s ? strokePath(s.pts, s.pen) : '');
  };
  const add = (e: PointerEvent) => {
    const s = stroke.current!;
    const { zoom } = camera.get();
    // Some engines report no coalesced events; the event itself is then the only sample.
    const samples = e.nativeEvent.getCoalescedEvents?.() ?? [];
    for (const c of samples.length ? samples : [e]) {
      const p = camera.screenToWorld(c.clientX, c.clientY);
      const n = s.pts.length;
      if (n && Math.hypot(p.x - s.pts[n - 2], p.y - s.pts[n - 1]) * zoom < 1) continue;
      s.pts.push(p.x, p.y);
    }
    if (s.pts.length > MAX_NUMBERS / 2) s.pts = thin(s.pts);
  };
  const finish = () => {
    const s = stroke.current;
    stroke.current = null;
    if (s) save(s.pts, s.pen, s.start);
    render();
  };

  return (
    <div
      className="tool-layer"
      data-tool="draw"
      onPointerDown={(e) => {
        if (e.button !== 0 || stroke.current) return;
        e.stopPropagation();
        e.currentTarget.setPointerCapture(e.pointerId);
        const pen = penRef.current;
        stroke.current = { id: e.pointerId, start: performance.now(), pen, pts: [] };
        if (path.current) path.current.style.fill = inkColor(pen.color);
        add(e);
        render();
      }}
      onPointerMove={(e) => {
        if (stroke.current?.id !== e.pointerId) return;
        if (!e.buttons) return finish(); // the release was missed
        add(e);
        render();
      }}
      onPointerUp={(e) => stroke.current?.id === e.pointerId && finish()}
      onPointerCancel={(e) => stroke.current?.id === e.pointerId && finish()}
    >
      <svg className="tool-layer__ink" aria-hidden="true">
        <g ref={group}>
          <path ref={path} />
        </g>
      </svg>
    </div>
  );
}
