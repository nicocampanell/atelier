import { useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from 'react';
import { REF_DRAG_MIME } from '../types';
import { refsStore } from '../refs/store';
import { useFileDrop } from '../add/useFileDrop';
import { idsInRect, minResize, resizeFromCorner, type Board, type Corner, type ItemPatch } from '../state/board';
import { FocusView } from './FocusView';
import type { BoardItem } from '../types';
import { BoardsOverview, type OverviewProps } from '../boards/BoardsOverview';
import { Block, type BlockHandlers } from './Block';
import { ResultsBar } from './ResultsBar';
import type { LeavingItem, SearchView } from '../state/searchView';
import { SelectionMenu } from './SelectionMenu';
import { isTypingTarget, type CameraApi } from './useCamera';
import { culled, nextWindow, type Rect } from './cull';
import { copySelectionText } from './copySelection';
import { InkLayer } from './InkLayer';
import { DOCK_GAP, dragDock, settleDock, type DockHit, type TileBox } from './geometry';
import { connectedGroups, pressSelection } from './outline';
import { TEXT_PAD_Y, measureText, resizeText, textFontSize } from './textBox';
import { CanvasContact } from './CanvasContact';
import { SETTLE_MS, prepareGlide, settleEasing } from './settle';
import { CanvasSelectionFrame } from './CanvasSelectionFrame';
import { groupMinScale, prepareSelectionResize } from './resizeSelection';
import type { Pen } from './ink';
import type { Tool } from './ToolBar';
import '../boards/boards.css';
import './canvas.css';

const DRAG_THRESHOLD = 3;
const NUDGE = 8;
const NUDGE_BIG = 32;

/** World px: the smallest side docking may shrink a card to. */
const DOCK_MIN_SIDE = 40;
const SETTLE_LAG_MS = 30;
function tileBox({ id, refId, x, y, w, h, boardId }: BoardItem): TileBox {
  const ref = refsStore.get(refId);
  return { id, x, y, w, h, folder: !!boardId, kind: ref?.ink ? 'ink' : ref?.textStyle ? 'text' : 'card' };
}

type Texts = Map<string, { body: string; fontSize: number }>;

/** Body and font of each text item, read once at gesture start: a legacy font follows the width until written. */
function textsOf(items: BoardItem[], ids: ReadonlySet<string>): Texts {
  return new Map(items.flatMap((item) => {
    const ref = ids.has(item.id) ? refsStore.get(item.refId) : undefined;
    return ref?.textStyle ? [[item.id, { body: ref.body ?? '', fontSize: textFontSize(item, ref) }] as const] : [];
  }));
}

const textHeightIn = (texts: Texts) => (id: string, w: number) => {
  const { body, fontSize } = texts.get(id)!;
  return measureText(body, fontSize, w).h;
};

/** A text docked above or below a tile that reads as a caption (one or two lines) is centred, once. */
function centerCaption(sizes: Record<string, ItemPatch>, items: BoardItem[], texts: Texts, target: TileBox, movingId: string) {
  const box = sizes[movingId];
  const text = texts.get(movingId);
  if (!text || !box || items.find((i) => i.id === movingId)?.textAlign) return sizes;
  const stacked = Math.abs(box.y! - (target.y + target.h + DOCK_GAP)) < 0.5 || Math.abs(box.y! + box.h! + DOCK_GAP - target.y) < 0.5;
  const lines = Math.round((box.h! - TEXT_PAD_Y * 2) / (text.fontSize * 1.2));
  return stacked && lines <= 2 ? { ...sizes, [movingId]: { ...box, textAlign: 'center' as const } } : sizes;
}

/** Text keeps its font through any change of width. */
const keepFonts = (sizes: Record<string, ItemPatch>, texts: Texts) =>
  Object.fromEntries(Object.entries(sizes).map(([id, box]) => [id, texts.has(id) ? { ...box, fontSize: texts.get(id)!.fontSize } : box]));

/** What a corner drag of (dx, dy) world px does to these tiles. */
function resizer(items: BoardItem[], members: TileBox[], corner: Corner): (dx: number, dy: number) => Record<string, ItemPatch> {
  const texts = textsOf(items, new Set(members.map((m) => m.id)));
  if (members.length === 1) {
    const [o] = members;
    const text = texts.get(o.id);
    if (text) return (dx) => keepFonts({ [o.id]: resizeText(o, corner, dx, text.body, text.fontSize) }, texts);
    const min = minResize(o, o.kind === 'ink');
    return (dx, dy) => ({ [o.id]: resizeFromCorner(o, corner, dx, dy, min) });
  }
  const minScale = groupMinScale(members, (m) => minResize(m, m.kind === 'ink'));
  const resize = prepareSelectionResize(members, corner, minScale, textHeightIn(texts));
  return (dx, dy) => keepFonts(resize(dx, dy), texts);
}

interface Drag {
  pointerId: number;
  sx: number;
  sy: number;
  lx: number;
  ly: number;
  started: boolean;
  ids: string[];
  origin: TileBox[];
  /** Translation applied so far, and the raw pointer travel it derives from (world px). */
  tx: number;
  ty: number;
  rx: number;
  ry: number;
  /** A plain click on one of several selected blocks collapses the selection to it. */
  collapseTo: string | null;
  /** The block was already the only selection when pressed: releasing without a drag opens it. */
  open?: boolean;
  /** Dragging a corner grip resizes instead of moving. */
  resize?: ReturnType<typeof resizer>;
  /** What a canceled resize puts back. */
  revert?: Record<string, ItemPatch>;
  hit: DockHit | null;
  /** The stationary tiles, captured at the first move. */
  targets: TileBox[];
}

type Point = { x: number; y: number };

export interface SearchLayer {
  /** Temporary result items; selection, drag, delete and duplicate act on these while a view is active. */
  board: Board;
  view: SearchView | null;
  /** Result blocks that are animating out. */
  leaving: LeavingItem[];
  onKeep(): void;
  /** Add just these results to the board. */
  onKeepItems(ids: string[]): void;
  onDone(): void;
}

interface Props {
  boardId: string | null;
  board: Board;
  /** The boards overview's own cards (the main area). */
  main: Board;
  camera: CameraApi;
  search: SearchLayer;
  /** Render the board's blocks (route 'board', or mid-transition). */
  showBoard: boolean;
  /** Cross-fade of the block layer during the swap. */
  boardFade: 'in' | 'out' | null;
  /** Render the boards overview tiles; null when they are not on screen. */
  overview: Omit<OverviewProps, 'camera'> | null;
  /** The inner card bounds of the overview board tiles, for drop hit testing. */
  tileItems: BoardItem[];
  /** A transition is running: the frame takes no input. */
  busy: boolean;
  /** Another page (library) covers the frame. */
  covered: boolean;
  /** Canvas mode; anything but 'cursor' covers the blocks with its own layer. */
  tool: Tool;
  pen: Pen;
  /** Text mode: a click at this world point. */
  onTextAt(world: Point): void;
  /** Floating chrome pinned to the frame (the bottom board bar). */
  bottom?: ReactNode;
  /** Files dropped from Finder: `at` is the world point on a board, null on the overview (library). */
  onFiles(files: File[], at: { x: number; y: number } | null): void;
  /** Item whose note is being edited inline. */
  editingItemId: string | null;
  onEditNote(itemId: string): void;
  onEditDone(): void;
  /** Right-click on a board: offer the add menu at `client`, adding at `world`. */
  onAddAt(client: Point, world: Point): void;
  /** Name and items of a nested board, for its card. */
  subBoard(boardId: string): { name: string; items: BoardItem[] } | undefined;
  onEnterBoard(boardId: string): void;
  /** Delete nested boards whose cards were deleted (the store also drops the cards). */
  onRemoveBoards(boardIds: string[]): void;
  /** Items were dropped onto a sub-board card; `from` is their top-left before the drag. */
  onMoveToBoard(itemIds: string[], boardId: string, from: { x: number; y: number }): void;
}


const NOOP_HANDLERS: BlockHandlers = {
  onPointerDown() {},
  onPointerMove() {},
  onPointerUp() {},
  onKeyDown() {},
  onDoubleClick() {},
};

const hasRef = (e: DragEvent) => Array.from(e.dataTransfer.types).includes(REF_DRAG_MIME);

/** Mounted cards from which the world gets its covering box (.canvas-cover in canvas.css). */
const COVER_AT = 200;
/** Zoomed past this, blocks swap their thumbnail for the full-size image. */
const HI_RES_ZOOM = 1.5;
/** Zoomed out past this (cards are a few dozen px), image blocks become plain color boxes. */
const LOW_ZOOM = 0.3;
/** The frame is fixed inset 0, so the window size stands in until it has one. */
const sizeOf = (camera: CameraApi) => {
  const s = camera.frameSize();
  return s.w ? s : { w: window.innerWidth, h: window.innerHeight };
};
const detailOf = (zoom: number) => (zoom > HI_RES_ZOOM ? 2 : zoom < LOW_ZOOM ? 0 : 1);

export function Canvas({
  boardId,
  board: baseBoard,
  main,
  camera,
  search,
  showBoard,
  boardFade,
  overview,
  tileItems,
  busy,
  covered,
  tool,
  pen,
  onTextAt,
  bottom,
  onFiles,
  editingItemId,
  onEditNote,
  onEditDone,
  onAddAt,
  subBoard,
  onEnterBoard,
  onRemoveBoards,
  onMoveToBoard,
}: Props) {
  const searchActive = search.view !== null;
  // While a search view is active, every interaction targets the temp items.
  const board = searchActive ? search.board : showBoard ? baseBoard : main;
  const { frameRef, worldRef } = camera;
  const [dropActive, setDropActive] = useState(false);
  const boardActive = (showBoard || !!overview) && !busy;
  const boardActiveRef = useRef(boardActive);
  useLayoutEffect(() => {
    boardActiveRef.current = boardActive;
  });

  const subBoardRef = useRef(subBoard);
  subBoardRef.current = subBoard;
  const coveredRef = useRef(covered);
  coveredRef.current = covered;
  const boardRef = useRef(board);
  /** What a dragged selection can drop into: folder cards, plus the board tiles on the overview. */
  const dropTargets = useRef<BoardItem[]>([]);
  useLayoutEffect(() => {
    boardRef.current = board;
    dropTargets.current = board === main ? [...main.items, ...tileItems.map((t) => ({ ...t, boardId: t.id, z: -1 }))] : board.items;
  });
  const baseBoardRef = useRef(baseBoard);
  useLayoutEffect(() => {
    baseBoardRef.current = baseBoard;
  });
  const drag = useRef<Drag | null>(null);
  const [gesture, setGesture] = useState<'move' | 'resize' | null>(null);
  const dragging = gesture === 'move';
  const [hoverId, setHoverId] = useState<string | null>(null);
  /** A dock is animating into place: the toolbar waits for it. */
  const [settling, setSettling] = useState(false);
  const settleTimer = useRef(0);
  const animations = useRef(new Map<string, Animation>());
  const [motionPreference] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)'));
  const [coarse] = useState(() => window.matchMedia('(pointer: coarse)').matches);
  const gesturesActive = boardActive && !covered && tool === 'cursor';
  const selectedBoxes = useMemo(() => board.items.filter((item) => board.selected.has(item.id)).map(tileBox), [board.items, board.selected]);

  // Trace current positions so the same boundary joins and splits during drag and resize.
  const [outlineZoom, setOutlineZoom] = useState(() => camera.get().zoom);
  useLayoutEffect(() => {
    if (!dragging) return;
    const sync = () => setOutlineZoom(camera.get().zoom);
    sync();
    return camera.subscribe(sync);
  }, [camera, dragging]);
  const groups = useMemo(() => connectedGroups(board.items.map(tileBox), dragging ? board.selected : undefined, outlineZoom), [board.items, board.selected, dragging, outlineZoom]);

  const finishSettle = (ids: string[]) => ids.forEach((id) => [id, `${id}:text`].forEach((key) => animations.current.get(key)?.cancel()));
  /** Visual only: the data already holds the final boxes. */
  const settle = (from: TileBox[], to: Record<string, ItemPatch>) => {
    if (motionPreference.matches) return;
    // Start the card and glyphs on the release clock, including time spent
    // waiting for the browser to paint the first animation frame.
    const start = performance.now();
    finishSettle(from.map((b) => b.id));
    let n = 0;
    for (const b of from) {
      const end = to[b.id];
      const el = frameRef.current?.querySelector<HTMLElement>(`[data-block="${b.id}"]`);
      if (!end || !el?.animate) continue;
      const delay = Math.min(n++ * SETTLE_LAG_MS, SETTLE_LAG_MS * 3);
      const options: KeyframeAnimationOptions = { duration: SETTLE_MS, delay, easing: settleEasing(), fill: 'backwards' };
      // Read where the words are now, before React commits the centred layout.
      const glide = end.textAlign === 'center' ? prepareGlide(el, { w: end.w!, h: end.h! }, 'center') : null;
      if (glide) queueMicrotask(() => animations.current.set(`${b.id}:text`, glide(options, start)));
      const motion = el.animate(
        [
          { translate: `${b.x - end.x!}px ${b.y - end.y!}px`, width: `${b.w}px`, height: `${b.h}px` },
          { translate: '0px 0px', width: `${end.w}px`, height: `${end.h}px` },
        ],
        options,
      );
      motion.startTime = start;
      animations.current.set(b.id, motion);
    }
    if (!n) return;
    setSettling(true);
    window.clearTimeout(settleTimer.current);
    settleTimer.current = window.setTimeout(() => setSettling(false), SETTLE_MS + SETTLE_LAG_MS * 3);
  };
  useEffect(() => () => window.clearTimeout(settleTimer.current), []);
  const [focus, setFocus] = useState<{ id: string; origin: DOMRect; items: BoardItem[] } | null>(null);
  const enterBoardRef = useRef(onEnterBoard);
  const moveToBoardRef = useRef(onMoveToBoard);
  useEffect(() => {
    enterBoardRef.current = onEnterBoard;
    moveToBoardRef.current = onMoveToBoard;
  });
  /** The folder card under a dragged selection ('over'), or one that just took it in ('received'). */
  const [folder, setFolder] = useState<{ id: string; state: 'over' | 'received' } | null>(null);
  const overRef = useRef<string | null>(null);
  const receivedTimer = useRef(0);
  useEffect(() => () => window.clearTimeout(receivedTimer.current), []);
  const setOver = (id: string | null) => {
    if (overRef.current === id) return;
    overRef.current = id;
    setFolder(id ? { id, state: 'over' } : null);
  };
  useLayoutEffect(() => {
    setHoverId(null);
    if (!drag.current) return;
    drag.current = null;
    setGesture(null);
    overRef.current = null;
    setFolder(null);
  }, [boardId, gesturesActive, searchActive]);
  /** A plain click: sub-board cards open their board, everything else opens the focus view. */
  const open = (el: HTMLElement, id: string) => {
    const item = boardRef.current.items.find((i) => i.id === id);
    if (!item) return;
    if (item.boardId) return enterBoardRef.current(item.boardId);
    const ref = refsStore.get(item.refId);
    if (ref?.textStyle && ref.userAdded) return editNoteRef.current(id);
    if (ref?.kind === 'note' && ref.userAdded) return; // double-click edits it instead
    setFocus({ id, items: boardRef.current.items.filter((i) => !refsStore.get(i.refId)?.ink), origin: (el.querySelector('.block__card') ?? el).getBoundingClientRect() });
  };
  const removeItems = (ids: string[]) => {
    const set = new Set(ids);
    const hit = boardRef.current.items.filter((i) => set.has(i.id));
    const plain = hit.filter((i) => !i.boardId).map((i) => i.id);
    if (plain.length) boardRef.current.remove(plain);
    const boards = hit.flatMap((i) => (i.boardId ? [i.boardId] : []));
    if (boards.length) onRemoveBoards(boards);
  };
  const removeRef = useRef(removeItems);
  useEffect(() => {
    removeRef.current = removeItems;
  });
  const openRef = useRef(open);
  useEffect(() => {
    openRef.current = open;
  });
  const editNoteRef = useRef(onEditNote);
  useLayoutEffect(() => {
    editNoteRef.current = onEditNote;
  });

  /** 0 = plain color boxes, 1 = thumbnails, 2 = full-size images. */
  const [detail, setDetail] = useState(() => detailOf(camera.get().zoom));
  const hiRes = detail === 2;
  const lowDetail = detail === 0;

  /* ---------- Viewport culling ---------- */
  // Only blocks inside `win` (one viewport of margin) are mounted. `win` is replaced in coarse steps, so
  // panning does not re-render React per frame. Selection, marquee, FocusView and undo work on item data, not DOM.
  const [win, setWin] = useState<Rect | null>(() => nextWindow(null, camera.get(), { w: window.innerWidth, h: window.innerHeight }));
  const [focusedId, setFocusedId] = useState<string | null>(null);
  useLayoutEffect(() => {
    const sync = () => {
      setDetail(detailOf(camera.get().zoom));
      setWin((w) => nextWindow(w, camera.get(), sizeOf(camera)));
    };
    sync();
    window.addEventListener('resize', sync);
    const off = camera.subscribe(sync);
    return () => {
      window.removeEventListener('resize', sync);
      off();
    };
  }, [camera]);

  /* ---------- Block gestures ---------- */
  const handlers = useRef<BlockHandlers>({
    onPointerDown(e, id) {
      if (e.button !== 0 || drag.current) return;
      e.stopPropagation();
      const b = boardRef.current;
      const selected = b.selected.has(id);
      let ids: string[];
      let collapseTo: string | null = null;
      if (e.shiftKey) {
        b.select([id], true);
        if (selected) return; // toggled off: nothing to drag
        ids = [...b.selected, id];
      } else if (selected) {
        ids = [...b.selected];
        if (ids.length > 1) collapseTo = id;
      } else {
        ids = pressSelection(b.items.map(tileBox), b.selected, id);
        b.select(ids, false);
      }
      b.bringToFront(ids);
      e.currentTarget.setPointerCapture(e.pointerId);
      const set = new Set(ids);
      drag.current = {
        pointerId: e.pointerId,
        sx: e.clientX,
        sy: e.clientY,
        lx: e.clientX,
        ly: e.clientY,
        started: false,
        ids,
        origin: b.items.filter((i) => set.has(i.id)).map(tileBox),
        tx: 0,
        ty: 0,
        rx: 0,
        ry: 0,
        collapseTo,
        open: selected && b.selected.size === 1,
        hit: null,
        targets: [],
      };
    },
    onPointerMove(e) {
      const d = drag.current;
      if (!d || d.pointerId !== e.pointerId) return;
      if (!e.buttons) {
        // Treat a missed release like cancellation, including restoring a live resize.
        endGestureRef.current(d.pointerId, 'pointercancel');
        return;
      }
      if (!d.started) {
        if (Math.hypot(e.clientX - d.sx, e.clientY - d.sy) < DRAG_THRESHOLD) return;
        d.started = true;
        const ids = new Set(d.ids);
        d.targets = boardRef.current.items.filter((i) => !ids.has(i.id)).map(tileBox);
        if (d.resize) finishSettle(d.ids);
        setGesture(d.resize ? 'resize' : 'move');
      }
      const z = camera.get().zoom;
      if (d.resize) {
        boardRef.current.resize(d.resize((e.clientX - d.sx) / z, (e.clientY - d.sy) / z));
        return;
      }
      // Track the raw pointer travel; any magnet is derived from it, so releasing one needs no memory.
      d.rx += (e.clientX - d.lx) / z;
      d.ry += (e.clientY - d.ly) / z;
      d.lx = e.clientX;
      d.ly = e.clientY;
      const p = camera.screenToWorld(e.clientX, e.clientY);
      const under = dropTargets.current
        .filter((i) => i.boardId && !d.ids.includes(i.id) && p.x >= i.x && p.x <= i.x + i.w && p.y >= i.y && p.y <= i.y + i.h)
        .sort((a, b) => b.z - a.z)[0];
      setOver(under?.id ?? null);
      // A folder drop wins over docking.
      const next = under ? null : dragDock(d.origin, d.rx, d.ry, d.targets, z, d.hit);
      d.hit = next?.hit ?? null;
      const tx = next?.dx ?? d.rx;
      const ty = next?.dy ?? d.ry;
      const dx = tx - d.tx;
      const dy = ty - d.ty;
      d.tx = tx;
      d.ty = ty;
      if (dx || dy) boardRef.current.move(d.ids, dx, dy);
    },
    onPointerUp(e, id) {
      const d = drag.current;
      if (!d || d.pointerId !== e.pointerId) return;
      drag.current = null;
      setGesture(null);
      if (d.resize) {
        // A resize applies live, so anything but a real release (Escape, cancel, lost capture) puts it back.
        if (d.started && e.type !== 'pointerup') boardRef.current.resize(d.revert!);
        return;
      }
      if (d.started) {
        const target = dropTargets.current.find((i) => i.id === overRef.current);
        if (target?.boardId && e.type === 'pointerup') {
          moveToBoardRef.current(d.ids, target.boardId, { x: Math.min(...d.origin.map((o) => o.x)), y: Math.min(...d.origin.map((o) => o.y)) });
          overRef.current = null;
          setFolder({ id: target.id, state: 'received' });
          window.clearTimeout(receivedTimer.current);
          receivedTimer.current = window.setTimeout(() => setFolder(null), 450);
          return;
        }
        setOver(null);
        if (e.type === 'pointercancel') {
          boardRef.current.move(d.ids, -d.tx, -d.ty);
        } else if (d.hit && e.type === 'pointerup') {
          const moved = d.origin.map((o) => ({ ...o, x: o.x + d.tx, y: o.y + d.ty }));
          const texts = textsOf(boardRef.current.items, new Set(d.ids));
          const fitted = keepFonts(settleDock(moved, d.targets, d.hit, DOCK_MIN_SIDE, textHeightIn(texts)), texts);
          const target = d.targets.find((t) => t.id === d.hit!.targetId)!;
          const sizes = centerCaption(fitted, boardRef.current.items, texts, target, d.hit.movingId);
          boardRef.current.resize(sizes);
          // The fitted tile leads, the rest follow a beat behind.
          settle([...moved].sort((a, b) => Number(b.id === d.hit!.movingId) - Number(a.id === d.hit!.movingId)), sizes);
        }
      } else if (e.type === 'pointerup' && !e.shiftKey) {
        if (d.collapseTo === id) boardRef.current.select([id], false);
        else if (d.open) openRef.current(e.currentTarget, id);
      }
    },
    onKeyDown(e: KeyboardEvent<HTMLElement>, id) {
      const k = e.key;
      if (k === 'Enter' && e.target === e.currentTarget) {
        e.preventDefault();
        openRef.current(e.currentTarget, id);
        return;
      }
      const dir = k === 'ArrowLeft' ? [-1, 0] : k === 'ArrowRight' ? [1, 0] : k === 'ArrowUp' ? [0, -1] : k === 'ArrowDown' ? [0, 1] : null;
      if (!dir) return;
      e.preventDefault();
      e.stopPropagation();
      const b = boardRef.current;
      const step = e.shiftKey ? NUDGE_BIG : NUDGE;
      if (!b.selected.has(id)) b.select([id], false);
      b.move(b.selected.has(id) ? [...b.selected] : [id], dir[0] * step, dir[1] * step);
    },
    onDoubleClick(e: MouseEvent<HTMLElement>, id) {
      const item = boardRef.current.items.find((i) => i.id === id);
      const ref = item && refsStore.get(item.refId);
      // Only notes the user wrote are editable; seed notes are not.
      if (ref?.kind !== 'note' || !ref.userAdded || ref.ink) return;
      e.stopPropagation();
      editNoteRef.current(id);
    },
  }).current;

  /** End the gesture from outside its element: a canceled one (Escape, Delete) never drops, docks or keeps a resize. */
  const endGesture = (pointerId: number, type: string) =>
    handlers.onPointerUp({ pointerId, type, shiftKey: false } as PointerEvent<HTMLElement>, '');
  const endGestureRef = useRef(endGesture);
  // The element holding the gesture can unmount under it, so its release is also heard on the window.
  useEffect(() => {
    const release = (e: globalThis.PointerEvent) => endGestureRef.current(e.pointerId, e.type);
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', release);
    return () => {
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', release);
    };
  }, []);

  /** Items as they are now, in the shape a canceled resize writes back. */
  const snapshot = (ids: string[]): Record<string, ItemPatch> =>
    Object.fromEntries(boardRef.current.items.filter((i) => ids.includes(i.id)).map(({ id, x, y, w, h, fontSize, autoWidth }) =>
      [id, { x, y, w, h, ...(fontSize === undefined ? null : { fontSize }), ...(autoWidth ? { autoWidth } : null) }]));

  function startCornerResize(e: PointerEvent<HTMLElement>) {
    if (e.button !== 0 || drag.current || !selectedBoxes.length) return;
    const corner = e.currentTarget.dataset.corner as Corner;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    const ids = selectedBoxes.map(({ id }) => id);
    drag.current = {
      pointerId: e.pointerId, sx: e.clientX, sy: e.clientY, lx: e.clientX, ly: e.clientY,
      started: false, ids, origin: selectedBoxes, tx: 0, ty: 0, rx: 0, ry: 0, collapseTo: null, hit: null, targets: [],
      resize: resizer(boardRef.current.items, selectedBoxes, corner),
      revert: snapshot(ids),
    };
  }

  function resizeByKey(e: KeyboardEvent<HTMLButtonElement>, corner: Corner) {
    if (drag.current) return;
    const step = (e.shiftKey ? NUDGE_BIG : NUDGE) / camera.get().zoom;
    const dx = e.key === 'ArrowRight' ? step : e.key === 'ArrowLeft' ? -step : 0;
    const dy = e.key === 'ArrowDown' ? step : e.key === 'ArrowUp' ? -step : 0;
    if (!dx && !dy) return;
    e.preventDefault();
    e.stopPropagation();
    boardRef.current.resize(resizer(boardRef.current.items, selectedBoxes, corner)(dx, dy));
  }

  /* ---------- Global keys ---------- */
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (isTypingTarget(e.target) || !boardActiveRef.current || document.querySelector('[aria-modal="true"]')) return;
      const b = boardRef.current;
      const gesture = drag.current;
      if (gesture && (e.key === 'Escape' || e.key === 'Delete' || e.key === 'Backspace')) endGestureRef.current(gesture.pointerId, 'pointercancel');
      if ((e.key === 'Delete' || e.key === 'Backspace') && b.selected.size) {
        e.preventDefault();
        removeRef.current([...b.selected]);
      } else if (e.key === 'Escape' && b.selected.size) {
        b.select([], false);
      }
    };
    const onCopy = (e: ClipboardEvent) => {
      if (coveredRef.current || !boardActiveRef.current || isTypingTarget(e.target) || document.querySelector('[aria-modal="true"]') || window.getSelection()?.toString()) return;
      const b = boardRef.current;
      const text = copySelectionText(b.items.filter((item) => b.selected.has(item.id)), refsStore.get, (id) => subBoardRef.current(id)?.name);
      if (!text || !e.clipboardData) return;
      e.clipboardData.setData('text/plain', text);
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('copy', onCopy);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('copy', onCopy);
    };
  }, []);

  /* ---------- Drop from search ---------- */
  const onDragOver = (e: DragEvent) => {
    if (!boardActiveRef.current || !hasRef(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    setDropActive(true);
  };
  const onDragLeave = (e: DragEvent) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropActive(false);
  };
  const onDrop = (e: DragEvent) => {
    setDropActive(false);
    if (!boardActiveRef.current || !hasRef(e)) return;
    e.preventDefault();
    const id = e.dataTransfer.getData(REF_DRAG_MIME);
    if (!refsStore.has(id)) return;
    const p = camera.screenToWorld(e.clientX, e.clientY);
    board.add(id, p.x, p.y);
  };

  /* ---------- Drop files from Finder ---------- */
  // Over a board tile the tile takes the files; anywhere else on the overview they go to the library.
  const overTile = (e: DragEvent) => !!(e.target as HTMLElement | null)?.closest?.('[data-tile]:not(.tile--new)');
  const fileDrop = useFileDrop({
    accept: (e) => boardActiveRef.current && !overTile(e),
    onFiles: (files, e) => onFiles(files, camera.screenToWorld(e.clientX, e.clientY)),
  });

  /* ---------- Marquee: drag on empty board canvas selects (useCamera leaves these drags to us) ---------- */
  const [box, setBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const marquee = useRef<{ id: number; sx: number; sy: number; base: string[]; moved: boolean } | null>(null);
  const onFrameDown = (e: PointerEvent<HTMLDivElement>) => {
    if (!boardActiveRef.current || e.button !== 0 || (e.target as HTMLElement).closest('[data-chrome],[data-block],[data-tile]')) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    marquee.current = { id: e.pointerId, sx: e.clientX, sy: e.clientY, base: e.shiftKey ? [...boardRef.current.selected] : [], moved: false };
  };
  /** Which tile the pointer is over, for hover arcs and group outlines. The overlay's grips keep the last one. */
  const onFrameOver = (e: PointerEvent<HTMLDivElement>) => {
    const target = e.target as Element;
    if (target.closest('[data-canvas-selection]')) return;
    setHoverId(target.closest<HTMLElement>('[data-block]')?.dataset.block ?? null);
  };
  const onFrameMove = (e: PointerEvent<HTMLDivElement>) => {
    const m = marquee.current;
    if (!m || m.id !== e.pointerId) return;
    if (!e.buttons) {
      marquee.current = null;
      setBox(null);
      return;
    }
    if (!m.moved && Math.hypot(e.clientX - m.sx, e.clientY - m.sy) < DRAG_THRESHOLD) return;
    m.moved = true;
    const f = e.currentTarget;
    const r = f.getBoundingClientRect();
    setBox({ x: Math.min(m.sx, e.clientX) - r.left - f.clientLeft, y: Math.min(m.sy, e.clientY) - r.top - f.clientTop, w: Math.abs(e.clientX - m.sx), h: Math.abs(e.clientY - m.sy) });
    const hits = idsInRect(boardRef.current.items, camera.screenToWorld(m.sx, m.sy), camera.screenToWorld(e.clientX, e.clientY));
    boardRef.current.select([...new Set([...m.base, ...hits])], false);
  };
  const onFrameUp = (e: PointerEvent<HTMLDivElement>) => {
    const m = marquee.current;
    if (!m || m.id !== e.pointerId) return;
    marquee.current = null;
    setBox(null);
    if (!m.moved && !e.shiftKey && e.type === 'pointerup') boardRef.current.select([], false);
  };
  const onContextMenu = (e: MouseEvent<HTMLDivElement>) => {
    if (!boardActiveRef.current || (e.target as HTMLElement).closest('[data-chrome],[data-tile]')) return;
    e.preventDefault();
    onAddAt({ x: e.clientX, y: e.clientY }, camera.screenToWorld(e.clientX, e.clientY));
  };

  // Always mounted, wherever the camera is: selected (so drag and resize), focused, being edited, folder drop target.
  const keep = new Set<string>([...main.selected, ...baseBoard.selected, ...search.board.selected, focusedId, focus?.id, editingItemId, folder?.id].filter((id) => id != null));
  const visibleGroups = groups.filter((group) => group.boxes.some(({ id, x, y, w, h }) =>
    keep.has(id) || id === hoverId || !win || (x < win.x + win.w && x + w > win.x && y < win.y + win.h && y + h > win.y),
  ));
  const overlay = boardActive && !covered && tool === 'cursor';
  const hovered = overlay && !gesture && !box && hoverId && !board.selected.has(hoverId) ? board.items.find((i) => i.id === hoverId) : undefined;
  const layerFade = showBoard ? (boardFade ?? undefined) : undefined;

  const dropTiles = useMemo(() => [...main.items, ...tileItems], [main.items, tileItems]);
  const selectedItems = board.items.filter((i) => board.selected.has(i.id));
  const mainShown = overview ? culled(main.items, win, keep) : [];
  const boardShown = showBoard ? culled(baseBoard.items, win, keep) : [];

  return (
    <div
      ref={frameRef}
      className={['canvas-frame', (dropActive || fileDrop.active) && 'is-drop', busy && 'is-busy', covered && 'is-covered'].filter(Boolean).join(' ')}
      inert={covered || undefined}
      onPointerDown={onFrameDown}
      onPointerOver={onFrameOver}
      onPointerLeave={() => setHoverId(null)}
      onPointerMove={onFrameMove}
      onPointerUp={onFrameUp}
      onPointerCancel={onFrameUp}
      onContextMenu={onContextMenu}
      onDragEnter={(e) => {
        onDragOver(e);
        fileDrop.handlers.onDragEnter(e);
      }}
      onDragOver={(e) => {
        onDragOver(e);
        fileDrop.handlers.onDragOver(e);
      }}
      onDragLeave={(e) => {
        onDragLeave(e);
        fileDrop.handlers.onDragLeave(e);
      }}
      onDrop={(e) => {
        onDrop(e);
        fileDrop.handlers.onDrop(e);
      }}
    >
      <div
        ref={worldRef}
        className={search.view?.settling ? 'canvas-world is-settling' : 'canvas-world'}
        onFocus={(e) => setFocusedId((e.target as HTMLElement).closest<HTMLElement>('[data-block]')?.dataset.block ?? null)}
        onBlur={() => setFocusedId(null)}
      >
        {mainShown.length + boardShown.length >= COVER_AT && <div className="canvas-cover" />}
        {/* Group outlines sit under both card layers, and cross-fade with the board's cards. */}
        <div className="contact-layer" data-fade={layerFade}>
          <CanvasContact groups={visibleGroups} zoom={outlineZoom} />
        </div>
        {overview && (
          <BoardsOverview {...overview} camera={camera} drop={folder}>
            {mainShown.map((item) => (
              <Block
                key={item.id}
                item={item}
                selected={main.selected.has(item.id)}
                dragging={dragging}
                hiRes={hiRes}
                lowDetail={lowDetail}
                editing={editingItemId === item.id}
                onEditDone={onEditDone}
                {...handlers}
              />
            ))}
          </BoardsOverview>
        )}
        {showBoard && (
          <div className="board-layer" data-fade={boardFade ?? undefined} inert={busy || undefined}>
            {boardShown.map((item) => (
              <Block
                key={item.id}
                item={item}
                selected={!searchActive && baseBoard.selected.has(item.id)}
                dragging={dragging}
                dimmed={searchActive && !search.view?.settling}
                hiRes={hiRes}
                lowDetail={lowDetail}
                board={item.boardId ? subBoard(item.boardId) : undefined}
                drop={folder?.id === item.id ? folder.state : undefined}
                editing={!searchActive && editingItemId === item.id}
                onEditDone={onEditDone}
                {...handlers}
              />
            ))}
            {search.leaving.map(({ item, delay }) => (
              <Block key={`out-${item.id}`} item={item} selected={false} dragging={false} phase="exit" delay={delay} {...NOOP_HANDLERS} />
            ))}
            {searchActive &&
              culled(search.board.items, win, keep).map((item) => {
                const delay = search.view?.enter.get(item.id);
                return (
                  <Block
                    key={item.id}
                    item={item}
                    selected={search.board.selected.has(item.id)}
                    dragging={dragging}
                    phase={delay === undefined ? undefined : 'enter'}
                    delay={delay}
                    hiRes={hiRes}
                    lowDetail={lowDetail}
                    editing={editingItemId === item.id}
                    onEditDone={onEditDone}
                    {...handlers}
                  />
                );
              })}
          </div>
        )}
        <div className="contact-layer overlay-layer" data-fade={layerFade}>
          <CanvasSelectionFrame camera={camera} coarse={coarse}
            selected={overlay ? selectedBoxes : []} hovered={hovered ? tileBox(hovered) : null}
            onPointerDown={startCornerResize}
            onPointerMove={(e) => handlers.onPointerMove(e, '')} onPointerUp={(e) => handlers.onPointerUp(e, '')}
            onKeyDown={resizeByKey} />
        </div>
      </div>
      {boardActive && tool === 'draw' && <InkLayer camera={camera} board={board} pen={pen} />}
      {boardActive && tool === 'hand' && <div className="tool-layer" data-tool="hand" />}
      {boardActive && tool === 'text' && (
        <div
          className="tool-layer"
          data-tool="text"
          onPointerDown={(e) => e.button === 0 && e.stopPropagation()}
          onClick={(e) => onTextAt(camera.screenToWorld(e.clientX, e.clientY))}
        />
      )}
      {box && <div className="marquee" style={{ left: box.x, top: box.y, width: box.w, height: box.h }} />}
      {focus && <FocusView items={focus.items} startId={focus.id} origin={focus.origin} onClose={() => setFocus(null)} />}
      <div className="canvas-chrome">
        {showBoard && (
          <ResultsBar
            view={search.view ? { label: search.view.label, count: search.board.items.length } : null}
            onKeep={search.onKeep}
            onDone={search.onDone}
          />
        )}
        {boardActive && selectedItems.length > 0 && !gesture && !settling && (
          <SelectionMenu
            camera={camera}
            items={selectedItems}
            tiles={board === main ? dropTiles : board.items}
            onAlign={(id, textAlign) => board.resize({ [id]: { textAlign } })}
            onAddToBoard={searchActive ? () => search.onKeepItems(selectedItems.map((i) => i.id)) : undefined}
            onDuplicate={() => board.duplicate(selectedItems.map((i) => i.id))}
            onDelete={() => removeItems(selectedItems.map((i) => i.id))}
          />
        )}
        {bottom}
      </div>
    </div>
  );
}
