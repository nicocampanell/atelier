// Adapted from Pond (MIT) apps/extension/entrypoints/background/screenshot.ts @ deb305e
// Visible-tab capture cropped to a CSS-pixel rect × dpr on an OffscreenCanvas in the service worker.
import { browser } from "wxt/browser";
import { findSelection } from "./frame";

export class ScreenshotError extends Error {}

export interface CropRect {
  x: number;
  y: number;
  w: number;
  h: number;
  dpr: number;
}

/** Pixel crop for a CSS-pixel rect; width/height are exactly round(rect × dpr) unless clipped by the bitmap. */
export function cropFor(rect: CropRect, bitmap: { width: number; height: number }) {
  const x = Math.max(0, Math.round(rect.x * rect.dpr));
  const y = Math.max(0, Math.round(rect.y * rect.dpr));
  const width = Math.max(1, Math.min(bitmap.width - x, Math.round(rect.w * rect.dpr)));
  const height = Math.max(1, Math.min(bitmap.height - y, Math.round(rect.h * rect.dpr)));
  return { x, y, width, height };
}

async function requireActiveTab(tabId: number, windowId: number) {
  const [current] = await browser.tabs.query({ active: true, windowId });
  if (current?.id !== tabId) {
    throw new ScreenshotError("The active tab changed. Go back to the page and capture it again.");
  }
}

export async function captureTab(tabId: number, windowId: number, rect?: CropRect): Promise<Blob> {
  await requireActiveTab(tabId, windowId);
  const dataUrl = await browser.tabs.captureVisibleTab(windowId, { format: "png" });
  const bitmap = await createImageBitmap(await (await fetch(dataUrl)).blob());
  try {
    const crop = rect ? cropFor(rect, bitmap) : { x: 0, y: 0, width: bitmap.width, height: bitmap.height };
    const canvas = new OffscreenCanvas(crop.width, crop.height);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new ScreenshotError("Screenshots aren't available.");
    ctx.drawImage(bitmap, crop.x, crop.y, crop.width, crop.height, 0, 0, crop.width, crop.height);
    return await canvas.convertToBlob({ type: "image/png" });
  } finally {
    bitmap.close();
  }
}

/** A small JPEG of the captured item for the on-page preview. Null when the bytes can't be decoded. */
export async function thumbnail(blob: Blob, max = 360): Promise<string | null> {
  try {
    const bitmap = await createImageBitmap(blob);
    const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
    const canvas = new OffscreenCanvas(Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)));
    canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: "image/jpeg", quality: 0.82 })).arrayBuffer());
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return `data:image/jpeg;base64,${btoa(binary)}`;
  } catch {
    return null;
  }
}

/** Finds Figma's selection outline in a full-tab screenshot and crops to it. Null when there isn't one. */
export async function cropToSelection(blob: Blob, point: { x: number; y: number }, dpr: number) {
  const bitmap = await createImageBitmap(blob);
  try {
    const full = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = full.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0);
    const found = findSelection(ctx.getImageData(0, 0, bitmap.width, bitmap.height), { x: point.x * dpr, y: point.y * dpr }, dpr);
    if (!found) return null;
    const out = new OffscreenCanvas(found.width, found.height);
    out.getContext("2d")!.drawImage(bitmap, found.x, found.y, found.width, found.height, 0, 0, found.width, found.height);
    return {
      blob: await out.convertToBlob({ type: "image/png" }),
      from: { x: found.x / dpr, y: found.y / dpr, w: found.width / dpr, h: found.height / dpr },
    };
  } finally {
    bitmap.close();
  }
}
