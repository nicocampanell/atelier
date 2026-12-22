// Real-weight proof using generated fixtures only. Run once online, then with --offline.
import { deflateSync } from 'node:zlib';
import { createEmbedder } from './index.mjs';

// A tiny generated image avoids reading a user's media.
function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let j = 0; j < 8; j++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const tag = Buffer.from(type);
  const length = Buffer.alloc(4); length.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([tag, data])));
  return Buffer.concat([length, tag, data, crc]);
}
function image(red, green, blue) {
  const header = Buffer.alloc(13); header.writeUInt32BE(32); header.writeUInt32BE(32, 4); header[8] = 8; header[9] = 2;
  const rows = Buffer.alloc(32 * (1 + 32 * 3));
  for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) {
    const i = y * 97 + 1 + x * 3; rows[i] = red; rows[i + 1] = green; rows[i + 2] = blue;
  }
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}
const first = image(30, 90, 220);
const second = image(220, 80, 30);
const samples = Float32Array.from({ length: 16000 }, (_, i) => 0.1 * Math.sin(2 * Math.PI * 440 * i / 16000));
const cases = [
  { kind: 'text', text: 'a blue square', task: 'query' },
  { kind: 'image', bytes: first },
  { kind: 'audio', samples, sampleRate: 16000 },
  { kind: 'video', frames: [{ bytes: first, timestamp: 0 }, { bytes: second, timestamp: 1 }], duration: 2 },
];
if (process.argv.includes('--offline')) {
  // Fail loudly if any dependency attempts a network fetch during replay.
  globalThis.fetch = async () => { throw new Error('Network disabled for offline smoke test'); };
}
const embedder = createEmbedder({ offline: process.argv.includes('--offline') });
let failed = false;
try {
  for (const item of cases) {
    const started = performance.now();
    try {
      const vector = await embedder.embed(item);
      const norm = Math.hypot(...vector);
      if (vector.length !== 768 || Math.abs(norm - 1) > 1e-5) throw new Error('Invalid vector');
      console.log(JSON.stringify({ kind: item.kind, dimensions: vector.length, norm, elapsedMs: Math.round(performance.now() - started) }));
    } catch (error) {
      failed = true;
      console.error(JSON.stringify({ kind: item.kind, error: String(error?.stack || error) }));
    }
  }
} finally {
  await embedder.dispose();
}
if (failed) process.exitCode = 1;
