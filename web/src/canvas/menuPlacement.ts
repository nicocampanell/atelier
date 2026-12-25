/** Where the selection toolbar goes. Everything in frame (screen) px. */

export type MenuSide = 'above' | 'below' | 'right' | 'left';
export type Rect = { x: number; y: number; w: number; h: number };
type Size = { w: number; h: number };

export const MENU_GAP = 12;
export const MENU_MARGIN = 8;
const SIDES: readonly MenuSide[] = ['above', 'below', 'right', 'left'];

const clamp = (v: number, max: number) => Math.min(Math.max(v, MENU_MARGIN), max - MENU_MARGIN);

/** The menu's rect on that side, kept inside the frame. */
export function menuRect(side: MenuSide, selection: Rect, menu: Size, frame: Size): Rect {
  const beside = side === 'left' || side === 'right';
  const x = side === 'right' ? selection.x + selection.w + MENU_GAP : side === 'left' ? selection.x - MENU_GAP - menu.w : selection.x + (selection.w - menu.w) / 2;
  const y = beside ? selection.y + (selection.h - menu.h) / 2 : side === 'above' ? selection.y - MENU_GAP - menu.h : selection.y + selection.h + MENU_GAP;
  return { x: clamp(x, frame.w - menu.w), y: clamp(y, frame.h - menu.h), w: menu.w, h: menu.h };
}

/** Whether there is room on that side without being pushed back over the selection. */
export function menuFits(side: MenuSide, selection: Rect, menu: Size, frame: Size): boolean {
  if (side === 'above') return selection.y - MENU_GAP - menu.h >= MENU_MARGIN;
  if (side === 'below') return selection.y + selection.h + MENU_GAP + menu.h <= frame.h - MENU_MARGIN;
  if (side === 'right') return selection.x + selection.w + MENU_GAP + menu.w <= frame.w - MENU_MARGIN;
  return selection.x - MENU_GAP - menu.w >= MENU_MARGIN;
}

const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

export const menuClear = (side: MenuSide, selection: Rect, menu: Size, frame: Size, tiles: readonly Rect[]) =>
  !tiles.some((tile) => overlaps(menuRect(side, selection, menu, frame), tile));

/** The first side with room that covers no other tile; failing that, the first with room (above, when it has it). */
export function chooseMenuSide(selection: Rect, menu: Size, frame: Size, tiles: readonly Rect[]): MenuSide {
  const fitting = SIDES.filter((side) => menuFits(side, selection, menu, frame));
  return fitting.find((side) => menuClear(side, selection, menu, frame, tiles)) ?? fitting[0] ?? 'above';
}
