import os from 'node:os';
import path from 'node:path';
import { AutoConfig, AutoModel, AutoProcessor, AutoTokenizer, RawImage, RawVideo, RawVideoFrame, env } from '@huggingface/transformers';

export const MODEL_ID = 'onnx-community/embeddinggemma-2-ONNX';
export const MODEL_REVISION = 'daa72c51243991dfcaf9f9137d2c573d8f7790c0';
export const DIMENSIONS = 768;
export const DEFAULT_CACHE_DIR = path.join(os.homedir(), 'Library', 'Caches', 'Atelier', 'embeddinggemma-2');

function normalize(values) {
  if (values.length !== DIMENSIONS || values.some((v) => !Number.isFinite(v))) throw new Error('Invalid model output');
  const length = Math.hypot(...values);
  if (!Number.isFinite(length) || length === 0) throw new Error('Invalid model output');
  return values.map((v) => v / length);
}

function disposeTensors(object) {
  for (const value of Object.values(object ?? {})) {
    if (value && typeof value.dispose === 'function' && Array.isArray(value.dims)) value.dispose();
  }
}

function checkedBytes(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0 || bytes.byteLength > 32 * 1024 * 1024) {
    throw new TypeError('Invalid image bytes');
  }
  return bytes;
}

function checkInput(input) {
  if (!input || typeof input !== 'object') throw new TypeError('Invalid embedding input');
  if (input.kind === 'text') {
    if (typeof input.text !== 'string' || !input.text.trim() || input.text.length > 200_000 || !['query', 'document'].includes(input.task)) throw new TypeError('Invalid text input');
  } else if (input.kind === 'image') {
    checkedBytes(input.bytes);
  } else if (input.kind === 'audio') {
    if (!(input.samples instanceof Float32Array) || input.sampleRate !== 16000 || input.samples.length === 0 || input.samples.length > 480_000 || input.samples.some((n) => !Number.isFinite(n))) throw new TypeError('Invalid audio input');
  } else if (input.kind === 'video') {
    if (!Array.isArray(input.frames) || !input.frames.length || input.frames.length > 32 || !Number.isFinite(input.duration) || input.duration <= 0) throw new TypeError('Invalid video input');
    let previous = -1;
    for (const frame of input.frames) {
      checkedBytes(frame?.bytes);
      if (!Number.isFinite(frame.timestamp) || frame.timestamp < 0 || frame.timestamp <= previous || frame.timestamp > input.duration) throw new TypeError('Invalid video timestamps');
      previous = frame.timestamp;
    }
  } else throw new TypeError('Unsupported embedding input');
}

let instanceActive = false;

/** One instance per process: Transformers.js uses process-wide model cache settings. */
export function createEmbedder({ cacheDir = DEFAULT_CACHE_DIR, offline = false } = {}) {
  if (instanceActive) throw new Error('Only one embedder may be active per process');
  if (typeof cacheDir !== 'string' || !path.isAbsolute(cacheDir) || typeof offline !== 'boolean') throw new TypeError('Invalid embedder options');
  instanceActive = true;
  env.cacheDir = cacheDir;
  // Offline mode still reads Transformers.js's local file cache.
  env.allowLocalModels = offline;
  env.allowRemoteModels = !offline;
  let loaded;
  let transition = Promise.resolve();
  let closed = false;

  async function load() {
    if (!loaded) {
      loaded = (async () => {
        const options = { revision: MODEL_REVISION };
        // Tokenizer metadata discovery in Transformers.js 4.3.1 ignores a pinned
        // revision in the cache. A direct local path makes offline discovery work.
        const modelSource = offline ? path.join(cacheDir, MODEL_ID, MODEL_REVISION) : MODEL_ID;
        const config = await AutoConfig.from_pretrained(modelSource, options);
        const model = await AutoModel.from_pretrained(modelSource, { ...options, config, device: 'cpu', dtype: 'q4' });
        try {
          const [processor, tokenizer] = await Promise.all([AutoProcessor.from_pretrained(modelSource, options), AutoTokenizer.from_pretrained(modelSource, options)]);
          return { model, processor, tokenizer };
        } catch (error) {
          await model.dispose();
          throw error;
        }
      })();
      loaded.catch(() => { loaded = undefined; });
    }
    return loaded;
  }

  async function run(model, inputs) {
    let output;
    try {
      output = await model(inputs);
      const rows = output?.sentence_embedding?.tolist();
      if (!Array.isArray(rows) || rows.length !== 1 || !Array.isArray(rows[0])) throw new Error('Invalid model output');
      return normalize(rows[0]);
    } finally {
      disposeTensors(output);
      disposeTensors(inputs);
    }
  }

  async function rawImage(bytes) {
    return RawImage.fromBlob(new Blob([Uint8Array.from(bytes)]));
  }

  async function execute(input) {
    const { model, processor, tokenizer } = await load();
    if (input.kind === 'text') {
      const value = input.text.replaceAll(/\s+/g, ' ').trim();
      const text = input.task === 'query' ? `task: search result | query: ${value}` : `title: none | text: ${value}`;
      return run(model, tokenizer([text], { padding: true, truncation: true, max_length: 2048 }));
    }
    if (input.kind === 'image') return run(model, await processor(null, await rawImage(input.bytes)));
    if (input.kind === 'audio') return run(model, await processor(null, null, input.samples));
    const result = new Array(DIMENSIONS).fill(0);
    for (let start = 0; start < input.frames.length; start += 16) {
      const batch = input.frames.slice(start, start + 16);
      const offset = batch[0].timestamp;
      const frames = await Promise.all(batch.map(async (frame) => new RawVideoFrame(await rawImage(frame.bytes), frame.timestamp - offset)));
      const duration = Math.min(input.duration - offset, batch.at(-1).timestamp - offset + 1);
      const vector = await run(model, await processor(null, null, null, new RawVideo(frames, duration)));
      for (let i = 0; i < DIMENSIONS; i += 1) result[i] += vector[i] * batch.length / input.frames.length;
    }
    return normalize(result);
  }

  return {
    embed(input) {
      if (closed) return Promise.reject(new Error('Embedder has been disposed'));
      try { checkInput(input); } catch (error) { return Promise.reject(error); }
      const operation = transition.then(() => execute(input));
      transition = operation.catch(() => {});
      return operation;
    },
    async dispose() {
      if (closed) return;
      closed = true;
      await transition;
      try { if (loaded) await (await loaded).model.dispose(); }
      finally { loaded = undefined; instanceActive = false; }
    },
  };
}
