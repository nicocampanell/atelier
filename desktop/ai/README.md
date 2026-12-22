# Local embeddings

This standalone Node module runs the full EmbeddingGemma 2 ONNX model locally using CPU Q4 weights. It does not upload inputs. It returns normalized 768-dimensional vectors. Text, images, 16 kHz mono audio and timestamped video frames are supported. Videos accept up to 32 decoded frames, and audio accepts up to 30 seconds. Decoding and sampling remain the caller's responsibility.

```js
import { createEmbedder } from './index.mjs';

const engine = createEmbedder();
const vector = await engine.embed({ kind: 'text', text: 'a quiet blue interface', task: 'query' });
await engine.dispose();
```

Inputs are `{kind:'text', text, task:'query'|'document'}`, `{kind:'image', bytes: Uint8Array}`, `{kind:'audio', samples: Float32Array, sampleRate: 16000}`, or `{kind:'video', frames:[{bytes:Uint8Array, timestamp:number}], duration:number}`. Video timestamps and duration use seconds. Image bytes should be a supported encoded image. Calls are queued and run one at a time. The caller must surface rejected promises, and should run this module outside the UI process. Only one instance may be active per process because Transformers.js uses global cache settings.

Call `await ensureModel()` from `ensure.mjs` before loading an offline embedder. It verifies each pinned file by size and SHA-256, downloads missing or corrupt files to temporary files, then atomically installs verified files. An optional `onProgress({file, bytes, total})` reports per-file progress. The default model cache is `~/Library/Caches/Atelier/embeddinggemma-2`. Set `offline: true` on the embedder to prohibit model downloads, or `cacheDir` on both calls to isolate a profile. A missing offline cache fails rather than falling back to network inference. The default cache is shared between local profiles and contains model artifacts, not user inputs. Do not persist the model's vectors without also recording the exported model ID, revision, dimensions, and input preprocessing version.

Run `npm ci` and `npm test` here. `node smoke.mjs` exercises all four modalities using generated fixtures and downloads weights. `node smoke.mjs --offline` repeats the same inference with cached weights and remote model access disabled. Cold CPU inference can take tens of seconds, and the model should be disposed when idle.

The model architecture and processing follow the [EmbeddingGemma 2 model card](https://huggingface.co/onnx-community/embeddinggemma-2-ONNX). The query/document formatting, video batching approach, and general local runtime design were informed by [Pond](https://github.com/raphaelsalaja/pond), which is MIT licensed. Review model and dependency license notices before distributing this module.
