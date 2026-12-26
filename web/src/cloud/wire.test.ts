import { expect, it } from 'vitest';
import { toWire } from './wire';

it('sends bytes and samples as base64, whole across chunks', () => {
  const bytes = Uint8Array.from({ length: 100_003 }, (_, i) => i % 256);
  const samples = new Float32Array([9, 0.25, -0.5]).subarray(1);
  const sent = toWire({ op: 'index', bytes, video: { samples } }) as { bytes: string; video: { samples: string } };
  expect(Uint8Array.from(atob(sent.bytes), (c) => c.charCodeAt(0))).toEqual(bytes);
  expect(new Float32Array(Uint8Array.from(atob(sent.video.samples), (c) => c.charCodeAt(0)).buffer)).toEqual(new Float32Array([0.25, -0.5]));
});
