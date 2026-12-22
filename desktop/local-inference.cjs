'use strict';
// Line-oriented local-only inference worker. Reuse the model during bursts of requests.
const fs = require('node:fs');
const {openIndex} = require('./index-store.cjs');
const MAX_INPUT = 45 * 1024 * 1024;
function validId(id) { return typeof id === 'string' && /^u-[a-zA-Z0-9-]{1,90}$/.test(id); }
function decodeBytes(value, limit) {
  if (!Array.isArray(value) || value.length > limit || value.some(n => !Number.isInteger(n) || n < 0 || n > 255)) throw Error('Invalid bytes');
  return Uint8Array.from(value);
}
function validate(input) {
  if (!input || typeof input !== 'object') throw Error('Invalid request');
  if (input.op === 'reconcile') {
    if (!Array.isArray(input.ids) || input.ids.length > 100000 || !input.ids.every(validId)) throw Error('Invalid ids');
  } else if (input.op === 'search') {
    if (typeof input.query !== 'string' || input.query.length > 1024 || (input.kind != null && !['image','link','note','video'].includes(input.kind))) throw Error('Invalid search');
  } else if (input.op === 'index') {
    if (!validId(input.id) || !['image','link','note','video'].includes(input.kind) || typeof input.text !== 'string' || input.text.length > 8192) throw Error('Invalid index');
    if (input.bytes !== undefined) input.bytes = decodeBytes(input.bytes, 25 * 1024 * 1024);
    if (input.video !== undefined) {
      const v = input.video;
      if (input.kind !== 'video' || !v || !Number.isFinite(v.duration) || v.duration <= 0 || !Array.isArray(v.frames) || !v.frames.length || v.frames.length > 6) throw Error('Invalid video');
      v.frames = v.frames.map(f => {
        if (!Number.isFinite(f.timestamp) || f.timestamp < 0 || f.timestamp > v.duration) throw Error('Invalid frame');
        return {...f, bytes: decodeBytes(f.bytes, 1024 * 1024)};
      });
      if (v.samples !== undefined) {
        if (!Array.isArray(v.samples) || v.samples.length > 480000 || v.samples.some(n => !Number.isFinite(n))) throw Error('Invalid samples');
        v.samples = Float32Array.from(v.samples);
      }
    }
  } else throw Error('Invalid operation');
  return input;
}

// JSON lines are processed sequentially. Exit after an idle minute to release model memory.
const readline = require('node:readline');
let model;
const run = openIndex(process.argv[2], async payload => {
  const {createEmbedder} = await import('./ai/index.mjs');
  model ??= await createEmbedder({offline:true});
  return model.embed(payload);
});
let tail = Promise.resolve();
let pending = 0;
let timer;
function arm() {
  clearTimeout(timer);
  timer = setTimeout(async () => {
    if (model) await model.dispose();
    process.exit(0);
  }, 60000);
}
arm();
readline.createInterface({input:process.stdin, crlfDelay:Infinity}).on('close', () => {
  // The app quit: finish queued writes, then release the model at once.
  tail.finally(() => process.exit(0));
}).on('line', line => {
  clearTimeout(timer);
  pending++;
  tail = tail.then(async () => {
    try {
      if (Buffer.byteLength(line) > MAX_INPUT) throw Error('Request too large');
      process.stdout.write(JSON.stringify({result:await run(validate(JSON.parse(line)))}) + '\n');
    } catch { process.stdout.write(JSON.stringify({error:'Local inference unavailable'}) + '\n'); }
  }).finally(() => { if (--pending === 0) arm(); });
});
