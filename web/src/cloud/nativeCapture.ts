import { saveDesktopCapture } from '../refs/desktopCapture';

export interface PendingCapture {
  id: string;
  source: 'figma' | 'slack';
  title: string;
  body?: string;
  url?: string;
  pngBase64?: string;
}

export function toDesktopCapture(item: PendingCapture): DesktopCapture {
  const { id, title, body, pngBase64 } = item;
  const source = item.source === 'figma' ? 'Figma' : 'Slack';
  const url = item.url?.startsWith('https://') ? item.url : undefined;
  if (!pngBase64) return { id, title, source, url, kind: 'note', text: body };
  if (pngBase64.length > 4 * Math.ceil(25 * 1024 * 1024 / 3)) throw new Error('Capture exceeds 25 MB.');
  const bytes = Uint8Array.from(atob(pngBase64), c => c.charCodeAt(0));
  return { id, title, source, url, kind: 'image', bytes, text: body };
}

/** Acknowledge only after the metadata and original are durable. The library subscription
 * uploads them and useBoards places each new reference once on the main canvas. */
export function startNativeCapture(userId: string, report: (message: string) => void) {
  const bridge = window.__TAURI_INTERNALS__;
  if (!bridge) return () => {};
  let stopped = false;
  let timer: number;
  let busy = false;
  let requested = false;
  const poll = async () => {
    if (stopped) return;
    if (busy) {
      requested = true;
      return;
    }
    window.clearTimeout(timer);
    busy = true;
    requested = false;
    let delay = 15000;
    try {
      // A first mount records existing references as already placed.
      if (localStorage.getItem('atelier.main.seen.v1.' + userId) === null) {
        delay = 400;
        return;
      }
      const item = await bridge.invoke('get_pending_capture', { userId }) as unknown as PendingCapture | null;
      if (!item || stopped) return;
      let success = false;
      try {
        await saveDesktopCapture(toDesktopCapture(item));
        success = true;
        delay = 50;
      } catch {
        report('Couldn’t save the capture. Check storage and try again.');
        delay = 5000;
      }
      await bridge.invoke('finish_capture', { userId, id: item.id, success });
    } catch {
      delay = 5000;
      if (!stopped) report('Capture unavailable. Retrying…');
    } finally {
      busy = false;
      if (!stopped) timer = window.setTimeout(poll, requested ? 0 : delay);
    }
  };
  window.addEventListener('atelier:pending-capture', poll);
  void poll();
  return () => {
    stopped = true;
    window.removeEventListener('atelier:pending-capture', poll);
    window.clearTimeout(timer);
  };
}
