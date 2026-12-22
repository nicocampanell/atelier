import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { DEFAULT_CACHE_DIR, MODEL_ID, MODEL_REVISION } from './index.mjs';

// Hashes for small files are SHA-256 values checked against the pinned Git blobs;
// large files use the SHA-256 in the Hugging Face revision manifest.
export const MODEL_FILES = Object.freeze([
  ['config.json', 5031, '8d011bfe08b5e345bbe0b81e5c6fd02c381920b345b986047bc2a33ce7b90d1d'],
  ['tokenizer_config.json', 1599, '17bd5d6e9364ca49a534e1502076593317c298d4a663623091ed45388f004874'],
  ['tokenizer.json', 32170510, '4d777ef5bdc1aa36227abdfb77c3e49e7b9c892d16e1b6bda41c393504828be4'],
  ['preprocessor_config.json', 560, '9344893f8d0573a46ebb2ca54c03f56d044cea194c8dcfb1f4d652240ac21daa'],
  ['processor_config.json', 1788, '168f6a08522f3ce5dea596d94d003af2fd691742d4f41fe1f9d8cce76bfbf69c'],
  ['chat_template.jinja', 1016, '4b852efc0b9960283e735363331e6f325b33bc74bdbaa076f595bc4e9b94d85e'],
  ['onnx/model_q4.onnx', 490742, 'f9eeba97acddf139b8ee2ddf04bc30dceafa88de93fadf74d7644e0d61a477a9'],
  ['onnx/model_q4.onnx_data', 174028800, 'c3975f2d1ab7a1878ae31a7d7a9b7804a827aff3800b60dfceafce21cac3df49'],
  ['onnx/vision_encoder_q4.onnx', 159400, '7ea284226d4938f0ad921ab091f1d80a9ca699aa802984ef5cd5eec4f4761d96'],
  ['onnx/vision_encoder_q4.onnx_data', 108957696, '0a9d6c927334f152a33dd90874f65d6ea5228999abe6a450d3f7813677fa704c'],
  ['onnx/audio_encoder_q4.onnx', 245543, 'c4cce3370e72262280d00293cac038896050a03a8e9a27e10b061ca97510296e'],
  ['onnx/audio_encoder_q4.onnx_data', 189075968, 'ba9328e6341360974083085b44b2bba265003bda564740f7c4c23ed9928f17e2'],
]);

async function matches(filename, size, expected) {
  try {
    if ((await stat(filename)).size !== size) return false;
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(filename)) hash.update(chunk);
    return hash.digest('hex') === expected;
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    throw error;
  }
}

/** Exported for isolated fixture tests. The caller controls the manifest and URL. */
export async function ensureFiles({ directory, files, baseUrl, fetchImpl = globalThis.fetch, onProgress = () => {} }) {
  if (!path.isAbsolute(directory) || !Array.isArray(files) || typeof fetchImpl !== 'function') throw new TypeError('Invalid model setup');
  for (const [name, size, expected] of files) {
    if (!/^[\w.-]+(?:\/[\w.-]+)*$/.test(name) || name.split('/').some((p) => p === '..' || p === '.') || !Number.isSafeInteger(size) || size <= 0 || !/^[a-f0-9]{64}$/.test(expected)) throw new TypeError('Invalid model manifest');
    const destination = path.join(directory, name);
    if (await matches(destination, size, expected)) continue;
    await mkdir(path.dirname(destination), { recursive: true });
    let lastError;
    for (let attempt = 0; attempt < 3; attempt++) {
      const temporary = `${destination}.${randomUUID()}.part`;
      try {
        const response = await fetchImpl(`${baseUrl}/${name}`, { signal: AbortSignal.timeout(180_000) });
        if (!response.ok || !response.body) throw new Error(`Model download failed (${response.status})`);
        let bytes = 0;
        const hash = createHash('sha256');
        const meter = new Transform({ transform(chunk, _encoding, done) {
          bytes += chunk.length;
          if (bytes > size) return done(new Error('Model file exceeds expected size'));
          hash.update(chunk);
          onProgress({ file: name, bytes, total: size });
          done(null, chunk);
        }});
        await pipeline(Readable.fromWeb(response.body), meter, createWriteStream(temporary, { flags: 'wx', mode: 0o600 }));
        if (bytes !== size || hash.digest('hex') !== expected) throw new Error('Model file failed integrity check');
        await rename(temporary, destination);
        lastError = undefined;
        break;
      } catch (error) {
        lastError = error;
      } finally {
        await rm(temporary, { force: true });
      }
    }
    if (lastError) throw lastError;
  }
}

const pending = new Map();

/** Ensure the pinned full multimodal model is present and verified. */
export function ensureModel({ cacheDir = DEFAULT_CACHE_DIR, onProgress } = {}) {
  if (typeof cacheDir !== 'string' || !path.isAbsolute(cacheDir)) return Promise.reject(new TypeError('Invalid cache directory'));
  if (!pending.has(cacheDir)) {
    const operation = ensureFiles({
      directory: path.join(cacheDir, MODEL_ID, MODEL_REVISION),
      files: MODEL_FILES,
      baseUrl: `https://huggingface.co/${MODEL_ID}/resolve/${MODEL_REVISION}`,
      onProgress,
    });
    pending.set(cacheDir, operation);
    // Coalesce only in-flight work. A later setup must recheck files that may
    // have been removed or corrupted since the previous verification.
    operation.then(() => pending.delete(cacheDir), () => pending.delete(cacheDir));
  }
  return pending.get(cacheDir);
}
