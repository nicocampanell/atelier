import { blockSize, processImage } from './image';
import { refsInternal, refsStore } from './store';
import type { Reference } from '../types';

/** A native capture ID stays stable across redelivery and retries. */
export async function saveDesktopCapture(capture: DesktopCapture): Promise<Reference> {
  if (!/^[a-z0-9-]{1,64}$/i.test(capture.id)) {
    throw new Error('This capture is invalid. Please try again.');
  }
  const id = `u-desktop-${capture.id}`;
  const existing = refsStore.get(id);
  if (existing) return existing;
  const kind = capture.kind ?? 'image';
  if (kind !== 'image' && kind !== 'note' && kind !== 'link') throw new Error('This capture is invalid. Please try again.');
  let url: string | undefined;
  if (capture.url) {
    try {
      const parsed = new URL(capture.url);
      if (!['http:', 'https:', 'file:'].includes(parsed.protocol)) throw new Error('Unsupported URL');
      url = parsed.href;
    } catch { throw new Error('This capture has an unsupported source link.'); }
  }
  const source = capture.source?.trim().slice(0, 300) || (kind === 'image' ? 'Screenshot' : kind === 'note' ? 'Selection' : 'Link');
  const title = capture.title?.trim().slice(0, 160) || (kind === 'image' ? 'Screenshot' : kind === 'note' ? 'Selected text' : 'Link');
  if (kind !== 'image') {
    if ((kind === 'note' && (!capture.text?.trim() || capture.text.length > 100_000)) || (kind === 'link' && !url)) throw new Error('This capture is empty or invalid.');
    const ref: Reference = {
      id, kind, title, source, tags: ['added'], color: kind === 'note' ? '#fffdf6' : '#e9e6e0',
      body: kind === 'note' ? capture.text : undefined, url, w: 240, h: kind === 'note' ? 160 : 96,
      status: 'ready', sync: 'local', userAdded: true,
    };
    if (!await refsInternal.addCapture(ref)) throw new Error('Could not save this capture. Check available storage and try again.');
    return ref;
  }
  if (!capture.bytes?.length || capture.bytes.length > 25 * 1024 * 1024) throw new Error('This capture is invalid. Please try again.');
  const original = new Blob([new Uint8Array(capture.bytes)], { type: 'image/png' });
  const processed = await processImage(original, { keepFile: true });
  const size = blockSize(processed.width, processed.height);
  const src = URL.createObjectURL(original);
  const thumbSrc = URL.createObjectURL(processed.thumb);
  const ref: Reference = {
    id, kind: 'image', title, source, url, body: capture.text?.slice(0, 100_000), tags: ['added'],
    color: processed.color, ...size, src, thumbSrc, status: 'ready', sync: 'local', userAdded: true,
  };
  if (!await refsInternal.addCapture(ref, original, processed.thumb)) {
    URL.revokeObjectURL(src);
    URL.revokeObjectURL(thumbSrc);
    throw new Error('Could not save this capture. Check available storage and try again.');
  }
  return ref;
}
