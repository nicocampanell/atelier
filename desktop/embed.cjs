'use strict';
const { utilityProcess, app } = require('electron');
const path = require('node:path');
let worker, next = 0;
const requests = new Map();
const validId = id => typeof id === 'string' && /^u-[a-zA-Z0-9-]{1,90}$/.test(id);
const kinds = ['image','link','note','video'];

function validVideo(video) {
  if (!video || !Number.isFinite(video.duration) || video.duration <= 0) return false;
  if (video.samples && (!(video.samples instanceof Float32Array) || video.samples.length > 480000)) return false;
  return Array.isArray(video.frames) && video.frames.length > 0 && video.frames.length <= 6 &&
    video.frames.every(f => f?.bytes instanceof Uint8Array && f.bytes.length <= 1024 * 1024 &&
      Number.isFinite(f.timestamp) && f.timestamp >= 0 && f.timestamp <= video.duration);
}

function valid(input) {
  if (!input || typeof input !== 'object') return false;
  switch (input.op) {
    case 'prepare': return true;
    case 'reconcile': return Array.isArray(input.ids) && input.ids.length <= 100000 && input.ids.every(validId);
    case 'index': return validId(input.id) && kinds.includes(input.kind) &&
      typeof input.text === 'string' && input.text.length <= 8192 &&
      (input.video === undefined || (input.kind === "video" && validVideo(input.video))) &&
      (input.bytes === undefined || (input.bytes instanceof Uint8Array && input.bytes.length <= 25 * 1024 * 1024));
    case 'search': return typeof input.query === 'string' && input.query.length <= 1024 &&
      (input.kind === undefined || kinds.includes(input.kind));
    default: return false;
  }
}

exports.embed = async input => {
  if (!valid(input) || requests.size >= 16) throw new Error('Invalid or busy search request');
  if (!worker) {
    const child = utilityProcess.fork(path.join(__dirname, 'inference.cjs'),
      [path.join(app.getPath('userData'), 'search.sqlite')], {serviceName:'Atelier local search'});
    worker = child;
    child.on('message', ({id, result, error}) => {
      const request = requests.get(id);
      if (!request) return;
      requests.delete(id);
      if (error) request.reject(new Error('Local index unavailable'));
      else request.resolve(result);
    });
    child.once('exit', () => {
      worker = undefined;
      for (const request of requests.values()) request.reject(new Error('Local search stopped'));
      requests.clear();
    });
  }
  return new Promise((resolve, reject) => {
    const id = ++next;
    requests.set(id, {resolve, reject});
    worker.postMessage({id, input});
  });
};
