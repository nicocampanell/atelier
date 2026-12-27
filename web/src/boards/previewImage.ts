// Board previews draw many cards a few pixels wide. Decoding each 640px thumbnail for that costs
// about 1 MB of memory per card, so small cards get a copy sized to what they cover.
import { useEffect, useState } from 'react';
import { blobStore, PREVIEW_SIZES } from '../refs/idb';

const CONCURRENCY = 6;

/** Long side of the copy for a card covering `px` device pixels; null means use the thumbnail itself. */
export const previewSize = (px: number) => PREVIEW_SIZES.find((size) => px <= size) ?? null;
type Size = (typeof PREVIEW_SIZES)[number];

/** Copies made this session, keyed by size and source URL. */
const made = new Map<string, string>();
const making = new Map<string, Promise<void>>();
const waiting: (() => void)[] = [];
let active = 0;

/** The copy, or null when the thumbnail is already no bigger. */
async function shrink(src: string, size: number): Promise<Blob | null> {
  // An <img> decodes off the main thread, several times faster here than createImageBitmap.
  const img = new Image();
  img.src = src;
  await img.decode();
  const scale = size / Math.max(img.naturalWidth, img.naturalHeight);
  if (!(scale < 1)) return null;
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
  return out;
}

/**
 * A copy kept from an earlier launch, or a new one. New ones are made a few at a time: decoding
 * every thumbnail at once would cost the memory this saves.
 */
function make(key: string, id: string, src: string, size: Size): Promise<void> {
  let job = making.get(key);
  if (!job) {
    job = (async () => {
      const kept = await blobStore.get(id, `p${size}`);
      if (kept) {
        made.set(key, URL.createObjectURL(kept));
        making.delete(key);
        return;
      }
      while (active >= CONCURRENCY) await new Promise<void>((resolve) => waiting.push(resolve));
      active++;
      try {
        const copy = await shrink(src, size).catch(() => null);
        made.set(key, copy ? URL.createObjectURL(copy) : src);
        if (copy) void blobStore.put(id, `p${size}`, copy);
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
export function usePreviewSrc(id: string, src: string | undefined, size: Size | null): string | undefined {
  const key = size !== null && src?.startsWith('blob:') ? `${size} ${src}` : null;
  const [last, setLast] = useState(() => (key ? made.get(key) : undefined));
  useEffect(() => {
    if (!key) return;
    let live = true;
    const show = () => live && setLast(made.get(key));
    if (made.has(key)) show();
    else void make(key, id, src!, size!).then(show);
    return () => {
      live = false;
    };
  }, [key, id, src, size]);
  return key ? (made.get(key) ?? last) : src;
}
