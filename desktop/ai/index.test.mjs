import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createEmbedder } from './index.mjs';

test('invalid inputs are rejected without loading a model and disposal releases the instance', async () => {
  const cacheDir = await mkdtemp(path.join(os.tmpdir(), 'atelier-ai-test-'));
  try {
    const embedder = createEmbedder({ cacheDir, offline: true });
    for (const input of [
      { kind: 'text', text: '', task: 'query' },
      { kind: 'text', text: 'query', task: 'unknown' },
      { kind: 'image', bytes: new Uint8Array() },
      { kind: 'audio', samples: new Float32Array([NaN]), sampleRate: 16000 },
      { kind: 'audio', samples: new Float32Array([0]), sampleRate: 44100 },
      { kind: 'video', frames: [], duration: 1 },
      { kind: 'video', frames: [{ bytes: new Uint8Array([1]), timestamp: 2 }], duration: 1 },
    ]) await assert.rejects(embedder.embed(input), TypeError);
    assert.throws(() => createEmbedder({ cacheDir }), /Only one/);
    await embedder.dispose();
    await assert.rejects(embedder.embed({ kind: 'text', text: 'hello', task: 'query' }), /disposed/);
    const next = createEmbedder({ cacheDir, offline: true });
    await assert.rejects(next.embed({ kind: 'text', text: 'hello', task: 'query' }));
    await next.dispose();
  } finally {
    await rm(cacheDir, { recursive: true, force: true });
  }
});
