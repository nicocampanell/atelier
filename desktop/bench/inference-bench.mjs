// Memory and latency of a search worker, driven over its JSON-lines protocol, on the fixture library.
//   node desktop/bench/inference-bench.mjs out.json [--runs=3] -- <worker command...>
// The index path is appended to the command. The worker runs as the app runs it: network denied,
// with only HOME and TMPDIR. Footprint is `footprint`'s phys_footprint and its kernel-kept peak.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtures = path.join(here, '../src-tauri/tests/fixtures');
const split = process.argv.indexOf('--');
const [out, ...flags] = process.argv.slice(2, split);
const command = process.argv.slice(split + 1);
const RUNS = Number(flags.find(f => f.startsWith('--runs='))?.slice(7) ?? 3);
const { library, queries } = JSON.parse(fs.readFileSync(path.join(fixtures, 'library.json')));
const bytes = file => Array.from(fs.readFileSync(path.join(fixtures, file)));
const samples = Array.from(new Float32Array(Uint8Array.from(fs.readFileSync(path.join(fixtures, 'audio.f32'))).buffer));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-inference-bench-'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const mb = b => Math.round(b / 1048576 * 10) / 10;
const load = () => os.loadavg().map(n => +n.toFixed(2));

function start(db) {
  const child = spawn('/usr/bin/sandbox-exec', ['-p', '(version 1)(allow default)(deny network*)', ...command, db],
    { env: { HOME: os.homedir(), TMPDIR: os.tmpdir() }, stdio: ['pipe', 'pipe', 'ignore'] });
  const waiting = [];
  readline.createInterface({ input: child.stdout }).on('line', line => waiting.shift()?.resolve(JSON.parse(line)));
  child.on('exit', () => waiting.splice(0).forEach(w => w.reject(new Error('worker exited'))));
  return {
    async send(request) {
      const at = performance.now();
      const reply = await new Promise((resolve, reject) => { waiting.push({ resolve, reject }); child.stdin.write(JSON.stringify(request) + '\n'); });
      if (reply.error) throw new Error(`${request.op} ${request.id ?? ''}: ${reply.error}`);
      return { result: reply.result, ms: performance.now() - at };
    },
    footprint() {
      const text = execFileSync('/usr/bin/footprint', ['-f', 'bytes', '-p', String(child.pid)], { encoding: 'utf8' });
      return { now: mb(Number(text.match(/phys_footprint: (\d+)/)[1])), peak: mb(Number(text.match(/phys_footprint_peak: (\d+)/)[1])) };
    },
    stop: () => new Promise(resolve => { child.on('exit', resolve); child.stdin.end(); }),
  };
}

const textRow = item => ({ op: 'index', id: item.id, kind: item.kind, text: item.text });
const mediaRow = item => item.kind === 'image' ? { ...textRow(item), bytes: bytes(item.file) }
  : { ...textRow(item), video: { duration: item.duration, frames: item.frames.map(f => ({ bytes: bytes(f.file), timestamp: f.timestamp })), ...(item.audio ? { samples } : {}) } };

const notes = library.filter(i => i.kind === 'note'), images = library.filter(i => i.kind === 'image');
const clip = library.find(i => i.kind === 'video');
const percentile = (values, p) => { const s = [...values].sort((a, b) => a - b); return +s[Math.min(s.length - 1, Math.floor(p * s.length))].toFixed(1); };
const median = values => percentile(values, 0.5);

async function indexing(name, modalities) {
  const db = path.join(tmp, `${name}.sqlite`);
  fs.rmSync(db, { force: true });
  const worker = start(db);
  const times = { text: [], image: [] };
  for (const item of [...notes, ...images, clip]) times.text.push((await worker.send(textRow(item))).ms);
  if (modalities.includes('image')) for (const item of images) times.image.push((await worker.send(mediaRow(item))).ms);
  // The frames first without sound, then with it, so each encoder is timed on its own.
  if (modalities.includes('video')) times.video = (await worker.send(mediaRow({ ...clip, audio: undefined }))).ms;
  if (modalities.includes('audio')) times.audio = (await worker.send(mediaRow(clip))).ms;
  for (const query of queries) await worker.send({ op: 'search', query });
  await sleep(3000);
  const footprint = worker.footprint();
  await worker.stop();
  return { db, footprint, times };
}

const runs = [];
for (let run = 1; run <= RUNS; run++) {
  const r = { run, loadBefore: load() };
  const textOnly = await indexing('text', []);
  const vision = await indexing('vision', ['image', 'video']);
  const all = await indexing('all', ['image', 'video', 'audio']);
  r.indexing = {
    textOnly: textOnly.footprint, textAndVision: vision.footprint, allModalities: all.footprint,
    textEmbedMs: median(textOnly.times.text.slice(1)), firstTextMs: +textOnly.times.text[0].toFixed(0),
    firstImageMs: +all.times.image[0].toFixed(0), imageEmbedMs: median(all.times.image.slice(1)),
    videoFourFramesMs: +all.times.video.toFixed(0), audioMs: +all.times.audio.toFixed(0),
  };
  // A library that has every modality, searched by a worker that only ever sees queries.
  const cold = [];
  for (let i = 0; i < 3; i++) {
    const worker = start(all.db);
    const at = performance.now();
    await worker.send({ op: 'search', query: queries[i] });
    cold.push(performance.now() - at);
    await worker.stop();
  }
  const worker = start(all.db);
  await worker.send({ op: 'search', query: queries[0] });
  const warm = [], repeat = [];
  for (const query of queries) warm.push((await worker.send({ op: 'search', query: query + ' ' })).ms);
  for (const query of queries) repeat.push((await worker.send({ op: 'search', query: query + ' ' })).ms);
  await sleep(3000);
  r.searching = { footprint: worker.footprint() };
  await worker.stop();
  // Literal results with a cold worker: an index with words and no vectors never loads the model.
  const literalDb = path.join(tmp, 'literal.sqlite');
  fs.copyFileSync(all.db, literalDb);
  execFileSync('/usr/bin/sqlite3', [literalDb, 'DELETE FROM vectors']);
  const literal = start(literalDb);
  const at = performance.now();
  await literal.send({ op: 'search', query: 'retriever' });
  r.searching.coldLiteralMs = +(performance.now() - at).toFixed(1);
  await literal.stop();
  Object.assign(r.searching, { coldFirstQueryMs: +median(cold).toFixed(0), warmP50Ms: percentile(warm, 0.5), warmP95Ms: percentile(warm, 0.95), repeatP50Ms: percentile(repeat, 0.5) });
  r.loadAfter = load();
  runs.push(r);
  console.log(JSON.stringify(r));
}

const pick = get => median(runs.map(get));
const summary = {};
const walk = (sample, keys, into) => {
  for (const [key, value] of Object.entries(sample)) {
    if (typeof value === 'number') into[key] = pick(r => [...keys, key].reduce((o, k) => o[k], r));
    else walk(value, [...keys, key], into[key] = {});
  }
};
walk({ indexing: runs[0].indexing, searching: runs[0].searching }, [], summary);
fs.writeFileSync(out, JSON.stringify({ measuredAt: new Date().toISOString(), machine: { cpus: os.cpus().length, memoryGB: os.totalmem() / 2 ** 30, darwin: os.release() }, command, units: { footprint: 'MB', time: 'ms' }, median: summary, runs }, null, 1) + '\n');
console.log(JSON.stringify(summary));
fs.rmSync(tmp, { recursive: true, force: true });
