// Board previews draw many cards a few pixels wide. Decoding each 640px thumbnail for that costs
// about 1 MB of memory per card, so small cards get a copy sized to what they cover.
import { useEffect, useState } from 'react';
import { blobStore } from '../refs/idb';

const SIZES = [64, 128, 256];
const CONCURRENCY = 6;

/** Long side of the copy for a card covering `px` device pixels; null means use the thumbnail itself. */
export const previewSize = (px: number): number | null => SIZES.find((size) => px <= size) ?? null;

/** Copies made this session, keyed by size and source URL. */
const made = new Map<string, string>();
const making = new Map<string, Promise<void>>();
const waiting: (() => void)[] = [];
let active = 0;

/** OffscreenCanvas where it exists: it reads back about twice as fast in WebKit. */
function resized(bitmap: ImageBitmap, width: number, height: number, type: string): Promise<Blob | null> {
  const offscreen = typeof OffscreenCanvas !== 'undefined';
  const canvas = offscreen ? new OffscreenCanvas(width, height) : Object.assign(document.createElement('canvas'), { width, height });
  // willReadFrequently keeps the pixels on the CPU, where they are read straight back.
  const ctx = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, width, height);
  if ('convertToBlob' in canvas) return canvas.convertToBlob({ type });
  return new Promise((resolve) => canvas.toBlob(resolve, type));
}

async function shrink(refId: string, src: string, size: number): Promise<string> {
  const blob = (await blobStore.get(refId, 'thumb')) ?? (await blobStore.get(refId, 'orig'));
  if (!blob) return src;
  const bitmap = await createImageBitmap(blob);
  try {
    const scale = size / Math.max(bitmap.width, bitmap.height);
    if (scale >= 1) return src;
    // PNG unless the source cannot be transparent.
    const type = blob.type === 'image/jpeg' ? 'image/jpeg' : 'image/png';
    const out = await resized(bitmap, Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)), type);
    return out ? URL.createObjectURL(out) : src;
  } finally {
    bitmap.close();
  }
}

/** A few at a time: decoding every thumbnail at once would cost the memory this saves. */
function make(key: string, refId: string, src: string, size: number): Promise<void> {
  let job = making.get(key);
  if (!job) {
    job = (async () => {
      while (active >= CONCURRENCY) await new Promise<void>((resolve) => waiting.push(resolve));
      active++;
      try {
        made.set(key, await shrink(refId, src, size).catch(() => src));
      } finally {
        active--;
        making.delete(key);
        waiting.shift()?.();
      }
    })();
    making.set(key, job);
  }
  return job;
}

/**
 * The URL a preview card should show. Only local (blob:) images are resized; while a copy is being
 * made this is the previous copy, or undefined so the card shows its colour.
 */
export function usePreviewSrc(refId: string, src: string | undefined, size: number | null): string | undefined {
  const key = size !== null && src?.startsWith('blob:') ? `${size} ${src}` : null;
  const [last, setLast] = useState(() => (key ? made.get(key) : undefined));
  useEffect(() => {
    if (!key) return;
    let live = true;
    const show = () => live && setLast(made.get(key));
    if (made.has(key)) show();
    else void make(key, refId, src!, size!).then(show);
    return () => {
      live = false;
    };
  }, [key, refId, src, size]);
  return key ? (made.get(key) ?? last) : src;
}
