// Board previews draw many cards a few pixels wide. Decoding each 640px thumbnail for that costs
// about 1 MB of memory per card, so small cards get a copy sized to what they cover.
import { useEffect, useState } from 'react';

const SIZES = [64, 128, 256];
const CONCURRENCY = 6;

/** Long side of the copy for a card covering `px` device pixels; null means use the thumbnail itself. */
export const previewSize = (px: number): number | null => SIZES.find((size) => px <= size) ?? null;

/** Copies made this session, keyed by size and source URL. */
const made = new Map<string, string>();
const making = new Map<string, Promise<void>>();
const waiting: (() => void)[] = [];
let active = 0;

async function shrink(src: string, size: number): Promise<string> {
  // An <img> decodes off the main thread, several times faster here than createImageBitmap.
  const img = new Image();
  img.src = src;
  await img.decode();
  const scale = size / Math.max(img.naturalWidth, img.naturalHeight);
  if (!(scale < 1)) return src;
  const width = Math.max(1, Math.round(img.naturalWidth * scale));
  const height = Math.max(1, Math.round(img.naturalHeight * scale));
  const canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(width, height) : Object.assign(document.createElement('canvas'), { width, height });
  // willReadFrequently keeps the pixels on the CPU, where they are read straight back.
  const ctx = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, width, height);
  img.src = '';
  // PNG keeps transparency.
  const out = 'convertToBlob' in canvas ? await canvas.convertToBlob({ type: 'image/png' }) : await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  return out ? URL.createObjectURL(out) : src;
}

/** A few at a time: decoding every thumbnail at once would cost the memory this saves. */
function make(key: string, src: string, size: number): Promise<void> {
  let job = making.get(key);
  if (!job) {
    job = (async () => {
      while (active >= CONCURRENCY) await new Promise<void>((resolve) => waiting.push(resolve));
      active++;
      try {
        made.set(key, await shrink(src, size).catch(() => src));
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
export function usePreviewSrc(src: string | undefined, size: number | null): string | undefined {
  const key = size !== null && src?.startsWith('blob:') ? `${size} ${src}` : null;
  const [last, setLast] = useState(() => (key ? made.get(key) : undefined));
  useEffect(() => {
    if (!key) return;
    let live = true;
    const show = () => live && setLast(made.get(key));
    if (made.has(key)) show();
    else void make(key, src!, size!).then(show);
    return () => {
      live = false;
    };
  }, [key, src, size]);
  return key ? (made.get(key) ?? last) : src;
}
