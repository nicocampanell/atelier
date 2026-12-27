import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { saveDesktopCapture } from '../refs/desktopCapture';
import { startNativeCapture, toDesktopCapture } from './nativeCapture';

vi.mock('../refs/desktopCapture', () => ({ saveDesktopCapture: vi.fn() }));

beforeEach(() => localStorage.setItem('atelier.main.seen.v1.owner', '[]'));
afterEach(() => {
  localStorage.removeItem('atelier.main.seen.v1.owner');
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it('keeps one Slack message and its permalink', () => {
  expect(toDesktopCapture({ id: 'a', title: 'Alex', source: 'slack', body: 'Review this', url: 'https://example.slack.com/archives/example' }))
    .toMatchObject({ kind: 'note', text: 'Review this', source: 'Slack', url: 'https://example.slack.com/archives/example' });
});

it.each([true, false])('finishes a frame capture only after storage settles (success %s)', async success => {
  vi.useFakeTimers();
  const invoke = vi.fn().mockResolvedValueOnce({ id: 'abc', source: 'figma', title: 'Frame', pngBase64: 'AQID' });
  vi.stubGlobal('__TAURI_INTERNALS__', { invoke });
  let finish!: () => void;
  vi.mocked(saveDesktopCapture).mockImplementationOnce(() => new Promise((resolve, reject) => {
    finish = () => success ? resolve({ id: 'ref' } as Awaited<ReturnType<typeof saveDesktopCapture>>) : reject(new Error('storage unavailable'));
  }));
  const stop = startNativeCapture('owner', vi.fn());
  await vi.advanceTimersByTimeAsync(500);
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(saveDesktopCapture).toHaveBeenCalledWith(expect.objectContaining({ bytes: new Uint8Array([1, 2, 3]), source: 'Figma' }));
  finish();
  await vi.advanceTimersByTimeAsync(1);
  expect(invoke).toHaveBeenLastCalledWith('finish_capture', { id: 'abc', userId: 'owner', success });
  stop();
  await vi.advanceTimersByTimeAsync(6000);
  expect(invoke).toHaveBeenCalledTimes(2);
});

it('wakes an idle queue and ignores notifications after teardown', async () => {
  vi.useFakeTimers();
  const invoke = vi.fn().mockResolvedValue(null);
  vi.stubGlobal('__TAURI_INTERNALS__', { invoke });
  const stop = startNativeCapture('owner', vi.fn());
  await vi.advanceTimersByTimeAsync(1000);
  expect(invoke).toHaveBeenCalledTimes(1);
  window.dispatchEvent(new Event('atelier:pending-capture'));
  expect(invoke).toHaveBeenLastCalledWith('get_pending_capture', { userId: 'owner' });
  stop();
  window.dispatchEvent(new Event('atelier:pending-capture'));
  await vi.advanceTimersByTimeAsync(30000);
  expect(invoke).toHaveBeenCalledTimes(2);
});

it.each(['native', 'loop'])('decodes every byte value (%s decoder)', (decoder) => {
  const bytes = Uint8Array.from({ length: 256 }, (_, i) => i);
  const native = vi.fn(() => bytes);
  vi.stubGlobal('Uint8Array', Object.assign(Uint8Array, { fromBase64: decoder === 'native' ? native : undefined }));
  const out = toDesktopCapture({ id: 'a', title: 'Frame', source: 'figma', pngBase64: btoa(String.fromCharCode(...bytes)) });
  expect([...out.bytes!]).toEqual([...bytes]);
  expect(native).toHaveBeenCalledTimes(decoder === 'native' ? 1 : 0);
});
