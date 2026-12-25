// The saved item's thumbnail: resolved from the page or the captured pixels, then flown into the top-center preview.
import { useLayoutEffect, useRef } from "react";
import type { PreviewMessage } from "../../utils/messages";
import { setPreview, type Preview } from "./store";

const cover = (source: CanvasImageSource, sw: number, sh: number): Preview["draw"] => (ctx, width, height) => {
  const scale = Math.max(width / sw, height / sh);
  ctx.drawImage(source, (width - sw * scale) / 2, (height - sh * scale) / 2, sw * scale, sh * scale);
};

/** The visible <img> or <video> showing this URL. Drawing it works even when cross-origin (display only). */
function findMedia(url: string) {
  for (const el of document.querySelectorAll<HTMLImageElement | HTMLVideoElement>("img, video")) {
    if (el.currentSrc !== url && el.src !== url) continue;
    const box = el.getBoundingClientRect();
    const width = el instanceof HTMLImageElement ? el.naturalWidth : el.videoWidth;
    const height = el instanceof HTMLImageElement ? el.naturalHeight : el.videoHeight;
    if (!width || !height || box.width < 8 || box.height < 8 || box.bottom <= 0 || box.top >= innerHeight) continue;
    return { el, width, height, box };
  }
  return null;
}

function selectionRect() {
  const selection = window.getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return undefined;
  const r = selection.getRangeAt(0).getBoundingClientRect();
  return r.width ? { x: r.x, y: r.y, w: r.width, h: r.height } : undefined;
}

export function receivePreview({ captureId, image, mediaUrl, text, from }: PreviewMessage) {
  if (text) return setPreview(captureId, { text, aspect: 4 / 3, from: selectionRect() });
  if (mediaUrl) {
    const media = findMedia(mediaUrl);
    if (!media) return;
    const { el, width, height, box } = media;
    return setPreview(captureId, {
      draw: cover(el, width, height),
      aspect: box.width / box.height,
      from: { x: box.x, y: box.y, w: box.width, h: box.height },
    });
  }
  if (!image) return;
  // Decoded here instead of an <img src>: page CSPs can block data: images, but not an ImageBitmap.
  const bytes = Uint8Array.from(atob(image.slice(image.indexOf(",") + 1)), (c) => c.charCodeAt(0));
  void createImageBitmap(new Blob([bytes], { type: "image/jpeg" }))
    .then((bitmap) => setPreview(captureId, { draw: cover(bitmap, bitmap.width, bitmap.height), aspect: bitmap.width / bitmap.height, from }))
    .catch(() => {});
}

/** Fits the item in 112×64 while keeping its shape, so a one-line message isn't cropped. Extremes are clamped. */
export function thumbSize(aspect: number) {
  const a = Math.min(6, Math.max(0.6, aspect || 1));
  return a > 112 / 64 ? { width: 112, height: Math.round(112 / a) } : { width: Math.round(64 * a), height: 64 };
}

export function Visual({ preview }: { preview: Preview }) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const size = thumbSize(preview.aspect ?? 1);

  useLayoutEffect(() => {
    const ctx = canvas.current?.getContext("2d");
    if (ctx) preview.draw?.(ctx, ctx.canvas.width, ctx.canvas.height);
    const el = box.current;
    const from = preview.from;
    if (!el?.animate || !from || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const to = el.getBoundingClientRect();
    // Starts exactly over the item, rises into its slot, overshoots by a hair and settles.
    el.animate(
      [
        { transform: `translate(${from.x - to.x}px, ${from.y - to.y}px) scale(${from.w / to.width}, ${from.h / to.height})`, easing: "cubic-bezier(0.3, 0.7, 0.1, 1)" },
        { transform: "translate(-1px, -3px) scale(1.03)", offset: 0.8, easing: "ease-in-out" },
        { transform: "none" },
      ],
      { duration: 620 },
    );
  }, [preview]);

  return (
    <div className="visual" ref={box} style={size} data-testid="toast-visual" aria-hidden>
      {preview.text ? <p>{preview.text}</p> : <canvas ref={canvas} width={size.width * 2} height={size.height * 2} />}
    </div>
  );
}
