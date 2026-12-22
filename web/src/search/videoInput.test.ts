import { afterEach, expect, it, vi } from 'vitest';
import { videoInput } from './videoInput';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('extracts six bounded frames, skips long audio and releases the video', async () => {
  const video = new EventTarget() as EventTarget & { src: string; duration: number; videoWidth: number; videoHeight: number; currentTime: number; load(): void; removeAttribute(): void };
  video.duration = 60;
  video.videoWidth = 1200;
  video.videoHeight = 600;
  video.src = '';
  video.load = () => { if (video.src) queueMicrotask(() => video.dispatchEvent(new Event('loadedmetadata'))); };
  video.removeAttribute = () => { video.src = ''; };
  Object.defineProperty(video, 'currentTime', { set: () => { queueMicrotask(() => video.dispatchEvent(new Event('seeked'))); } });
  const canvas = { width: 0, height: 0, getContext: () => ({ drawImage: vi.fn() }), toBlob: (done: (blob: Blob) => void) => done(new Blob(['frame'])) };
  const originalCreate = document.createElement.bind(document);
  vi.spyOn(document, 'createElement').mockImplementation(((name: string) => name === 'video' ? video : name === 'canvas' ? canvas : originalCreate(name)) as typeof document.createElement);
  const revokeObjectURL = vi.fn();
  vi.stubGlobal('URL', { createObjectURL: () => 'blob:test', revokeObjectURL });
  const result = await videoInput(new Blob(['video']));
  expect(result.frames).toHaveLength(6);
  expect(result.frames[5].timestamp).toBeLessThan(30);
  expect(result.duration).toBe(60);
  expect(result.samples).toBeUndefined();
  expect([canvas.width, canvas.height]).toEqual([400, 200]);
  expect(revokeObjectURL).toHaveBeenCalledWith('blob:test');
});
