// Labelled eval for the pilot's semantic search: right things, and only those.
//   node desktop/bench/search-eval.mjs [--bin path] [--no-scores]
// Corpus JPEGs in /tmp/altelier-search/corpus are made from macOS's built-in user pictures.
// Everything is local; the worker runs with the network denied, as the app runs it.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { execFileSync, spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const arg = process.argv.indexOf('--bin');
const bin = path.resolve(arg > 0 ? process.argv[arg + 1] : path.join(here, '../src-tauri/target/release/atelier-pilot'));
const out = '/tmp/altelier-search';
const corpus = path.join(out, 'corpus');
const labels = JSON.parse(fs.readFileSync(path.join(here, 'search-eval.json'), 'utf8'));

fs.mkdirSync(corpus, { recursive: true });
for (const { file } of labels.items) {
  if (!file || fs.existsSync(path.join(corpus, file))) continue;
  const wanted = file.replace('.jpg', '');
  const source = ['Animals', 'Flowers', 'Fun', 'Instruments', 'Nature', 'Sports']
    .flatMap(d => fs.readdirSync(`/Library/User Pictures/${d}`).map(n => `/Library/User Pictures/${d}/${n}`))
    .find(p => path.basename(p, '.heic').toLowerCase().replaceAll(' ', '-') === wanted);
  execFileSync('sips', ['-s', 'format', 'jpeg', '-Z', '512', source, '--out', path.join(corpus, file)], { stdio: 'ignore' });
}

function worker(db) {
  const child = spawn('/usr/bin/sandbox-exec', ['-p', '(version 1)(allow default)(deny network*)', bin, '--inference-worker', db], { stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = readline.createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  return {
    async send(request) {
      child.stdin.write(JSON.stringify(request) + '\n');
      const { value, done } = await lines.next();
      if (done) throw new Error('worker exited');
      const reply = JSON.parse(value);
      if (!('result' in reply)) throw new Error(`${request.op} ${request.id ?? request.query}: ${reply.error}`);
      return reply.result;
    },
    close: () => child.stdin.end(),
  };
}

const mean = xs => xs.reduce((a, b) => a + b, 0) / (xs.length || 1);
const short = id => id.replace(/^u-(img-)?/, '');
const list = ids => ids.length > 8 ? `${ids.slice(0, 8).map(short).join(', ')}, … (${ids.length})` : ids.map(short).join(', ') || '(nothing)';
const results = {};

for (const [size, members] of Object.entries(labels.libraries)) {
  const items = members ? labels.items.filter(i => members.includes(i.id)) : labels.items;
  const present = new Set(items.map(i => i.id));
  const db = path.join(out, `${size}.sqlite`);
  const w = worker(db);
  const started = Date.now();
  await w.send({ op: 'reconcile', ids: [...present] });
  for (const { id, kind, text, file } of items) {
    await w.send({ op: 'index', id, kind, text, ...(file && { bytes: [...fs.readFileSync(path.join(corpus, file))] }) });
  }
  console.log(`\n=== ${size}: ${items.length} items (indexed in ${((Date.now() - started) / 1000).toFixed(1)}s) ===`);

  const rows = [];
  for (const { q, type, expect, ok = [] } of labels.queries) {
    const expected = expect.filter(id => present.has(id));
    const allowed = ok.filter(id => present.has(id));
    const got = await w.send({ op: 'search', query: q });
    const literal = await w.send({ op: 'search', query: q, literalOnly: true });
    const good = got.filter(id => expected.includes(id) || allowed.includes(id)).length;
    rows.push({
      q, type, expected, ok: allowed, got, literal,
      top1: expected.length ? Number(expected.includes(got[0])) : null,
      recall: expected.length ? got.filter(id => expected.includes(id)).length / expected.length : null,
      precision: expected.length ? (got.length ? good / got.length : 0) : null,
      // Nothing expected: anything returned is wrong, apart from "ok" items.
      pass: expected.every(id => got.includes(id)) && good === got.length && (!expected.length || expected.includes(got[0])),
    });
  }
  w.close();
  results[size] = rows;

  const positive = rows.filter(r => r.expected.length);
  const negative = rows.filter(r => r.type === 'negative');
  const absent = rows.filter(r => r.type !== 'negative' && !r.expected.length);
  const silent = set => `${set.filter(r => r.got.every(id => r.ok.includes(id))).length}/${set.length}`;
  console.log(`positive queries      ${positive.length}`);
  console.log(`top-1 accuracy        ${mean(positive.map(r => r.top1)).toFixed(3)}`);
  console.log(`mean recall           ${mean(positive.map(r => r.recall)).toFixed(3)}`);
  console.log(`mean precision        ${mean(positive.map(r => r.precision)).toFixed(3)}`);
  console.log(`mean number returned  ${mean(rows.map(r => r.got.length)).toFixed(2)} (wanted ${mean(rows.map(r => r.expected.length)).toFixed(2)})`);
  console.log(`negatives empty       ${silent(negative)}`);
  if (absent.length) console.log(`absent target empty   ${silent(absent)}`);
  console.log(`queries fully right   ${rows.filter(r => r.pass).length}/${rows.length}`);
  console.log('failing:');
  for (const r of rows.filter(r => !r.pass)) console.log(`  [${r.type}] "${r.q}" want ${list(r.expected)} | got ${list(r.got)}`);
}

fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(results, null, 1));

if (!process.argv.includes('--no-scores')) {
  // Query vectors from the Node pipeline, document and image vectors from what the binary stored.
  const { createEmbedder } = await import('../ai/index.mjs');
  const embedder = createEmbedder({ offline: true });
  const vectors = {};
  for (const { q } of labels.queries) vectors[q] = await embedder.embed({ kind: 'text', task: 'query', text: q });
  await embedder.dispose();

  const scores = {};
  for (const [size, rows] of Object.entries(results)) {
    const db = new DatabaseSync(path.join(out, `${size}.sqlite`), { readOnly: true });
    const stored = db.prepare('SELECT id,channel,kind,data FROM vectors JOIN refs USING(id)').all().map(({ data, ...row }) => {
      const buffer = Buffer.from(data);
      return { ...row, vector: Array.from({ length: buffer.length / 4 }, (_, i) => buffer.readFloatLE(i * 4)) };
    });
    db.close();
    scores[size] = rows.map(({ q, type, expected, ok, literal, got }) => ({
      query: q, type, expected, ok, literal, returned: got,
      scores: stored.map(({ id, channel, kind, vector }) => ({ id, channel, kind, score: +vector.reduce((s, v, i) => s + v * vectors[q][i], 0).toFixed(6) }))
        .sort((a, b) => b.score - a.score),
    }));
  }
  fs.writeFileSync(path.join(out, 'scores.json'), JSON.stringify(scores));
  console.log(`\nscores: ${path.join(out, 'scores.json')}`);
}
