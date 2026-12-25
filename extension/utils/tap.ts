// Mirrors the Mac helper (desktop/native): two clean Option taps within 550 ms. Anything else in between cancels.
export const DOUBLE_TAP_MS = 550;
const MAX_HOLD_MS = 400;

export function createDoubleTap() {
  let downAt: number | null = null;
  let firstAt: number | null = null;
  const reset = () => { downAt = null; firstAt = null; };
  return {
    reset,
    /** True on the release that completes a double tap. */
    key(e: KeyboardEvent, now: number): boolean {
      if (e.key !== "Alt" || e.metaKey || e.ctrlKey || e.shiftKey) {
        reset();
        return false;
      }
      if (e.type === "keydown") {
        if (!e.repeat) downAt = now;
        return false;
      }
      if (downAt === null || now - downAt > MAX_HOLD_MS) {
        reset();
        return false;
      }
      downAt = null;
      if (firstAt !== null && now - firstAt <= DOUBLE_TAP_MS) {
        firstAt = null;
        return true;
      }
      firstAt = now;
      return false;
    },
  };
}
