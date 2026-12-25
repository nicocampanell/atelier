import { afterEach, describe, expect, it, vi } from "vitest";
import { EXIT_MS, dismiss, getState, setPreview, showState } from "../entrypoints/overlay.content/store";
import { thumbSize } from "../entrypoints/overlay.content/visual";

afterEach(() => vi.useRealTimers());

describe("saved preview", () => {
  it("keeps the first look, lets pixels replace a placeholder, and keeps where it came from", () => {
    const from = { x: 1, y: 2, w: 3, h: 4 };
    const first = () => {};
    setPreview("a", { from });
    setPreview("a", { draw: first });
    setPreview("a", { draw: () => {} });
    expect(getState().previews.a).toEqual({ draw: first, from });
  });

  it("animates out before removing the toast and its pixels, and keeps the preview through a retry", () => {
    vi.useFakeTimers();
    setPreview("b", { text: "hello" });
    showState({ state: "failed", captureId: "b", message: "offline", retry: true });
    showState({ state: "sending", captureId: "b" });
    expect(getState().previews.b?.text).toBe("hello");
    dismiss("b");
    expect(getState().toasts.find((t) => t.state.captureId === "b")?.leaving).toBe(true);
    vi.advanceTimersByTime(EXIT_MS);
    expect(getState().toasts.find((t) => t.state.captureId === "b")).toBeUndefined();
    expect(getState().previews.b).toBeUndefined();
  });

  it("sizes the thumbnail to the item's shape within legible limits", () => {
    expect(thumbSize(1)).toEqual({ width: 64, height: 64 });
    expect(thumbSize(12)).toEqual({ width: 112, height: 19 });
    expect(thumbSize(0.1)).toEqual({ width: 38, height: 64 });
  });
});
