// Golden token ids, vectors, mel features and rankings from the Node pipeline (the Electron app's).
//   node desktop/bench/inference-golden.mjs     (needs npm ci in desktop/ai and the cached model)
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { make, out } from './inference-fixtures.mjs';
import { createEmbedder, DEFAULT_CACHE_DIR, MODEL_ID, MODEL_REVISION } from '../ai/index.mjs';

const require = createRequire(import.meta.url);
const { openIndex } = require('../index-store.cjs');
const { AutoProcessor, AutoTokenizer, env } = await import(path.join(path.dirname(fileURLToPath(import.meta.url)), '../ai/node_modules/@huggingface/transformers/dist/transformers.node.mjs'));

const { library, queries } = await make();
const read = name => new Uint8Array(fs.readFileSync(path.join(out, name)));
const samples = new Float32Array(read('audio.f32').buffer);
const pack = values => Buffer.from(Float32Array.from(values).buffer).toString('base64');
const embedder = createEmbedder({ offline: true });
env.allowLocalModels = true;
env.allowRemoteModels = false;
const model = path.join(DEFAULT_CACHE_DIR, MODEL_ID, MODEL_REVISION);
const tokenizer = await AutoTokenizer.from_pretrained(model);
const processor = await AutoProcessor.from_pretrained(model);

const texts = [];
const cases = [
  ...queries.slice(0, 4).map(t => ['query', t]),
  ['document', 'Poster   typography\n study — Swiss grid, Helvetica Neue'],
  ['document', '\uFEFF東京の夜\u00a0café ☕️ naïve  '],
  ['document', 'next\u0085line stays'],
  ['document', 'lorem ipsum <b> 12345 '.repeat(350)],
];
for (const [task, text] of cases) {
  const value = text.replaceAll(/\s+/g, ' ').trim();
  const prompt = task === 'query' ? `task: search result | query: ${value}` : `title: none | text: ${value}`;
  const ids = tokenizer([prompt], { padding: true, truncation: true, max_length: 2048, return_tensor: false }).input_ids[0].map(Number);
  texts.push({ task, text, ids, vector: pack(await embedder.embed({ kind: 'text', task, text })) });
}
const images = [];
for (const item of library.filter(i => i.kind === 'image')) images.push({ file: item.file, vector: pack(await embedder.embed({ kind: 'image', bytes: read(item.file) })) });
const clip = library.find(i => i.kind === 'video');
const video = pack(await embedder.embed({ kind: 'video', duration: clip.duration, frames: clip.frames.map(f => ({ bytes: read(f.file), timestamp: f.timestamp })) }));
const audio = pack(await embedder.embed({ kind: 'audio', samples, sampleRate: 16000 }));
// Mel features for a short clip, whole and with a partial last frame.
const mel = [];
for (const length of [samples.length, 3001]) {
  const inputs = await processor(null, null, samples.slice(0, length));
  mel.push({ length, frames: inputs.input_features.dims[1], mask: Array.from(inputs.input_features_mask.data, Number).join(''), tokens: inputs.input_ids.data.length - 4, features: pack(inputs.input_features.data) });
}

// Rankings from the real index store, so fusion, cutoff and tie order are covered too.
const run = openIndex(':memory:', input => embedder.embed(input));
for (const item of library) {
  const row = { op: 'index', id: item.id, kind: item.kind, text: item.text };
  if (item.kind === 'image') row.bytes = read(item.file);
  if (item.kind === 'video') row.video = { duration: item.duration, frames: item.frames.map(f => ({ bytes: read(f.file), timestamp: f.timestamp })), samples };
  await run(row);
}
const rankings = [];
for (const query of queries) rankings.push({ query, top: (await run({ op: 'search', query })).slice(0, 10) });
for (const kind of ['image', 'video']) rankings.push({ query: 'ocean and sand', kind, top: (await run({ op: 'search', query: 'ocean and sand', kind })).slice(0, 10) });
// Notes alone, where media channels cannot crowd them out.
for (const query of queries) rankings.push({ query, kind: 'note', top: (await run({ op: 'search', query, kind: 'note' })).slice(0, 10) });

fs.writeFileSync(path.join(out, 'golden.json'), JSON.stringify({ texts, images, video, audio, mel, rankings }) + '\n');
console.log({ texts: texts.length, images: images.length, mel: mel.map(m => [m.length, m.frames, m.tokens]), rankings: rankings.length, sizes: rankings.map(r => r.top.length).join(' ') });
await embedder.dispose();
