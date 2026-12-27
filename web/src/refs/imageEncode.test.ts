import { afterEach, expect, it, vi } from 'vitest';
import { processImage } from './image';

/** A canvas like WKWebView's: asked for WebP it returns PNG. `alpha` is every pixel's opacity. */
function stubCanvas(alpha: number, sizes: Record<string, number>, webp = false) {
  vi.stubGlobal('createImageBitmap', async () => ({ width: 100, height: 100, close() {} }));
  vi.stubGlobal('OffscreenCanvas', class {
    width: number;
    height: number;
    constructor(width: number, height: number) {
      this.width = width;
      this.height = height;
    }
    getContext() {
      const { width, height } = this;
      return {
        drawImage() {},
        getImageData: () => ({ data: new Uint8ClampedArray(width * height * 4).fill(alpha) }),
      };
    }
    async convertToBlob({ type }: { type: string }) {
      const out = type === 'image/webp' && !webp ? 'image/png' : type;
      return new Blob([new Uint8Array(sizes[out])], { type: out });
    }
  });
}
afterEach(() => vi.unstubAllGlobals());

const photo = new Blob(['x'], { type: 'image/jpeg' });
const types = async () => {
  const { thumb, original } = await processImage(photo);
  return [thumb.type, original.type];
};

it('stores opaque photos as JPEG when the engine cannot encode WebP', async () => {
  stubCanvas(255, { 'image/png': 600, 'image/jpeg': 170 });
  expect(await types()).toEqual(['image/jpeg', 'image/jpeg']);
});

it('keeps PNG when any pixel is transparent', async () => {
  stubCanvas(128, { 'image/png': 600, 'image/jpeg': 170 });
  expect(await types()).toEqual(['image/png', 'image/png']);
});

it('keeps PNG when it is smaller than JPEG', async () => {
  stubCanvas(255, { 'image/png': 20, 'image/jpeg': 170 });
  expect(await types()).toEqual(['image/png', 'image/png']);
});

it('leaves engines that encode WebP alone', async () => {
  stubCanvas(255, { 'image/webp': 100, 'image/jpeg': 170 }, true);
  expect(await types()).toEqual(['image/webp', 'image/webp']);
});
