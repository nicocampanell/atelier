// Writes src-tauri/src/background.f32: the mean embedding of queries about nothing in particular.
// Search measures every match from a vector's score against it. Rerun if the model changes.
//   node desktop/bench/search-background.mjs
import fs from 'node:fs';
import { createEmbedder } from '../ai/index.mjs';

const queries = ['qwpo mmnv', 'xkcd vrrt plonk', 'lorem ipsum dolor', 'something', 'a thing I saw', 'random stuff', 'untitled', 'hello there',
  '12345', 'what is this', 'miscellaneous', 'the', 'ok', 'new item', 'how are you', 'nothing in particular'];

const embedder = createEmbedder({ offline: true });
const mean = new Float32Array(768);
for (const text of queries) {
  const vector = await embedder.embed({ kind: 'text', task: 'query', text });
  vector.forEach((v, i) => { mean[i] += v / queries.length; });
}
await embedder.dispose();
fs.writeFileSync(new URL('../src-tauri/src/background.f32', import.meta.url), Buffer.from(mean.buffer));
console.log('wrote', mean.byteLength, 'bytes');
