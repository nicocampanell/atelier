import { beforeEach, describe, expect, it } from "vitest";
import { findSelection } from "../utils/frame";
import { createDoubleTap } from "../utils/tap";

const key = (type: "keydown" | "keyup", name = "Alt", extra: Partial<KeyboardEvent> = {}) =>
  ({ type, key: name, repeat: false, metaKey: false, ctrlKey: false, shiftKey: false, ...extra }) as KeyboardEvent;

describe("double Option", () => {
  let tap: ReturnType<typeof createDoubleTap>;
  beforeEach(() => { tap = createDoubleTap(); });
  const press = (at: number, hold = 80) => { tap.key(key("keydown"), at); return tap.key(key("keyup"), at + hold); };

  it("fires on two clean taps within 550 ms", () => {
    expect(press(1000)).toBe(false);
    expect(press(1300)).toBe(true);
  });
  it("ignores slow, held, and chorded presses", () => {
    press(1000);
    expect(press(2000)).toBe(false);
    expect(press(3000, 600)).toBe(false);
    tap.reset();
    press(4000);
    tap.key(key("keydown"), 4200);
    tap.key(key("keydown", "ArrowLeft"), 4210);
    expect(tap.key(key("keyup"), 4250)).toBe(false);
    tap.reset();
    press(5000);
    tap.key(key("keydown", "Alt", { metaKey: true }), 5200);
    expect(tap.key(key("keyup"), 5250)).toBe(false);
  });
  it("is cancelled by pointer or scroll input between taps", () => {
    press(1000);
    tap.reset();
    expect(press(1200)).toBe(false);
  });
});

function image(width: number, height: number) {
  const data = new Uint8ClampedArray(width * height * 4).fill(240);
  const paint = (x: number, y: number) => data.set([13, 153, 255, 255], (y * width + x) * 4);
  const outline = (x: number, y: number, w: number, h: number) => {
    for (let i = x; i < x + w; i++) { paint(i, y); paint(i, y + h - 1); }
    for (let i = y; i < y + h; i++) { paint(x, i); paint(x + w - 1, i); }
  };
  return { data, width, height, paint, outline };
}

describe("Figma selection outline", () => {
  it("finds the rectangle around the click, inside the outline", () => {
    const img = image(300, 200);
    img.outline(40, 30, 200, 120);
    expect(findSelection(img, { x: 100, y: 80 }, 1)).toEqual({ x: 44, y: 34, width: 192, height: 112 });
  });
  it("skips small blue content inside the frame", () => {
    const img = image(300, 200);
    img.outline(40, 30, 200, 120);
    for (let y = 70; y < 90; y++) for (let x = 130; x < 140; x++) img.paint(x, y);
    expect(findSelection(img, { x: 100, y: 80 }, 1)).toMatchObject({ x: 44, width: 192 });
  });
  it("returns null when there is no complete outline", () => {
    const img = image(300, 200);
    for (let y = 0; y < 200; y++) img.paint(40, y);
    expect(findSelection(img, { x: 100, y: 80 }, 1)).toBeNull();
  });
});
