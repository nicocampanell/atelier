import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ensureFiles, ensureModel, MODEL_FILES } from './ensure.mjs';
import { DEFAULT_CACHE_DIR, MODEL_ID, MODEL_REVISION } from './index.mjs';

test('downloads, verifies, reuses and safely replaces model files', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'atelier-model-'));
  const content = Buffer.from('known fixture');
  const files = [['artifact', content.length, createHash('sha256').update(content).digest('hex')]];
  let calls = 0;
  const fetchImpl = async () => { calls++; return new Response(content); };
  try {
    await ensureFiles({ directory, files, baseUrl: 'https://example.invalid', fetchImpl });
    assert.deepEqual(await readFile(path.join(directory, 'artifact')), content);
    await ensureFiles({ directory, files, baseUrl: 'https://example.invalid', fetchImpl });
    assert.equal(calls, 1);
    await writeFile(path.join(directory, 'artifact'), 'bad');
    await assert.rejects(ensureFiles({ directory, files, baseUrl: 'https://example.invalid', fetchImpl: async () => new Response('wrong') }), /integrity/);
    assert.equal(await readFile(path.join(directory, 'artifact'), 'utf8'), 'bad');
    await ensureFiles({ directory, files, baseUrl: 'https://example.invalid', fetchImpl });
    assert.deepEqual(await readFile(path.join(directory, 'artifact')), content);
    await assert.rejects(ensureFiles({ directory, files: [['../outside', 1, 'a'.repeat(64)]], baseUrl: 'https://example.invalid', fetchImpl }), /manifest/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('repairs a removed model file after a successful setup', { skip: !MODEL_FILES.every(([name]) => existsSync(path.join(DEFAULT_CACHE_DIR, MODEL_ID, MODEL_REVISION, name))) }, async () => {
  const cacheDir = await mkdtemp(path.join(os.tmpdir(), 'atelier-model-repeat-'));
  const source = path.join(DEFAULT_CACHE_DIR, MODEL_ID, MODEL_REVISION);
  const target = path.join(cacheDir, MODEL_ID, MODEL_REVISION);
  const originalFetch = globalThis.fetch;
  let requests = 0;
  try {
    for (const [name] of MODEL_FILES) {
      await mkdir(path.dirname(path.join(target, name)), { recursive: true });
      await symlink(path.join(source, name), path.join(target, name));
    }
    await ensureModel({ cacheDir });
    await unlink(path.join(target, 'config.json'));
    const config = await readFile(path.join(source, 'config.json'));
    globalThis.fetch = async () => { requests++; return new Response(config); };
    await Promise.all([ensureModel({ cacheDir }), ensureModel({ cacheDir })]);
    assert.equal(requests, 1);
    assert.deepEqual(await readFile(path.join(target, 'config.json')), config);
  } finally {
    globalThis.fetch = originalFetch;
    await rm(cacheDir, { recursive: true, force: true });
  }
});
