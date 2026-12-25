// Adapted from Pond (MIT) apps/extension/entrypoints/overlay.content/store.ts @ deb305e
import type { CaptureState } from "../../lib/contracts";

export interface ToastItem {
  state: CaptureState;
  updatedAt: number;
  /** Set while the dismiss animation runs. */
  leaving?: boolean;
}
export interface Preview {
  /** Draws the item into a canvas of the given size, filling it. */
  draw?: (ctx: CanvasRenderingContext2D, width: number, height: number) => void;
  /** width / height of the item. */
  aspect?: number;
  text?: string;
  from?: { x: number; y: number; w: number; h: number };
}
export interface OverlayState {
  toasts: ToastItem[];
  /** The region tool's hint while it is open. */
  region: string | false;
  previews: Record<string, Preview>;
  hidden: boolean;
}

let state: OverlayState = { toasts: [], region: false, hidden: false, previews: {} };
const listeners = new Set<() => void>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();

function set(next: Partial<OverlayState>) {
  state = { ...state, ...next };
  for (const l of listeners) l();
}

export const getState = () => state;
export function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** How long a toast stays once it reaches this state. "saved" outlives polling (~30 s) and is replaced by "ready". */
function lifetime(s: CaptureState): number | null {
  switch (s.state) {
    case "sending": return null;
    case "saved": return 40_000;
    case "failed": return s.retry ? 20_000 : 8_000;
    default: return 4_500;
  }
}

export const EXIT_MS = 200;

export function dismiss(captureId: string) {
  clearTimeout(timers.get(captureId));
  set({ toasts: state.toasts.map((t) => (t.state.captureId === captureId ? { ...t, leaving: true } : t)) });
  timers.set(captureId, setTimeout(() => {
    timers.delete(captureId);
    const { [captureId]: _gone, ...previews } = state.previews;
    set({ toasts: state.toasts.filter((t) => t.state.captureId !== captureId), previews });
  }, EXIT_MS));
}

/** The first look wins, except that pixels replace a placeholder that had none. */
export function setPreview(captureId: string, preview: Preview) {
  const current = state.previews[captureId];
  if (current?.draw || (current && !preview.draw)) return;
  set({ previews: { ...state.previews, [captureId]: { ...preview, from: preview.from ?? current?.from } } });
}

export function showState(update: CaptureState) {
  const others = state.toasts.filter((t) => t.state.captureId !== update.captureId);
  const existing = state.toasts.find((t) => t.state.captureId === update.captureId);
  const item = { state: update, updatedAt: Date.now() };
  // Keep position when updating in place.
  const toasts = existing
    ? state.toasts.map((t) => (t.state.captureId === update.captureId ? item : t))
    : [...others, item];
  clearTimeout(timers.get(update.captureId));
  const ms = lifetime(update);
  if (ms !== null) timers.set(update.captureId, setTimeout(() => dismiss(update.captureId), ms));
  set({ toasts, hidden: false });
  // Shared-DOM trail so tests (and curious users) can see the real sequence of states.
  const host = document.querySelector("atelier-overlay");
  if (host) {
    const trail = (host.getAttribute("data-history") ?? "").split(",").filter(Boolean);
    if (trail[trail.length - 1] !== update.state) trail.push(update.state);
    host.setAttribute("data-history", trail.join(","));
  }
}

export const setRegion = (region: string | false) => set({ region });
export const setHidden = (hidden: boolean) => set({ hidden, region: hidden ? false : state.region });
