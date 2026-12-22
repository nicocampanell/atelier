'use strict';
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');

const MAX_CAPTURE_BYTES = 25 * 1024 * 1024;
const PNG_HEADER = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function validId(id) { return typeof id === 'string' && ID.test(id); }
async function captureBytes(file) {
  const stat = await fs.lstat(file);
  if (stat.isFile() && stat.size > MAX_CAPTURE_BYTES) throw Object.assign(new Error('The capture is too large.'), { code: 'CAPTURE_TOO_LARGE' });
  if (!stat.isFile() || stat.size < PNG_HEADER.length) throw new Error('The capture is empty or not a file.');
  const bytes = await fs.readFile(file);
  if (!bytes.subarray(0, PNG_HEADER.length).equals(PNG_HEADER)) throw new Error('The capture was not a valid PNG image.');
  return bytes;
}
function describeFailure(err) {
  if (err?.code === 'ENOSPC') return { code: 'disk_full', message: 'Free some disk space and try again.' };
  if (err?.code === 'CAPTURE_TOO_LARGE') return { code: 'capture_too_large', message: 'That capture is too large to save (over 25 MB). Select a smaller region and try again.' };
  return { code: err?.killed ? 'capture_timeout' : 'capture_failed', message: 'Screenshot failed. Check Capture → Capture Access, then try Capture Region.' };
}
// Tracks captures sent to the renderer. A failed one stays known, so a later
// successful retry acknowledgement is still accepted, exactly once.
function deliveryTracker() {
  const sent = new Map(), failed = new Map();
  return {
    has: id => sent.has(id),
    send(id, value) { failed.delete(id); sent.set(id, value); },
    fail(id) {
      if (!sent.has(id)) return false;
      failed.set(id, sent.get(id));
      sent.delete(id);
      return true;
    },
    settle(id) {
      const value = sent.get(id) ?? failed.get(id);
      sent.delete(id); failed.delete(id);
      return value;
    },
    clear() { sent.clear(); failed.clear(); },
  };
}
function makeCaptureStore(folder) {
  return {
    async init() { await fs.mkdir(folder, { recursive: true, mode: 0o700 }); },
    async pending() {
      const names = await fs.readdir(folder);
      return names.filter(name => name.endsWith('.png') && validId(name.slice(0, -4))).sort().map(name => name.slice(0, -4));
    },
    async create(runPicker, metadata) {
      const id = randomUUID();
      const temp = path.join(folder, `${id}.tmp`);
      const dest = path.join(folder, `${id}.png`);
      try {
        await runPicker(temp);
        let bytes;
        try { bytes = await captureBytes(temp); }
        catch (error) { if (error.code === 'ENOENT') return null; throw error; }
        // Publish the PNG last so a replay never sees an image without its source.
        if (metadata) await fs.writeFile(dest+'.meta', JSON.stringify(metadata), {mode:0o600,flag:'wx'});
        try { await fs.rename(temp, dest); }
        catch (error) { await fs.rm(dest+'.meta',{force:true}); throw error; }
        return { id, bytes };
      } finally { await fs.rm(temp, { force: true }); }
    },
    async read(id) {
      if (!validId(id)) throw new Error('Invalid capture ID.');
      const dest = path.join(folder, id+'.png');
      let metadata;
      try { metadata = JSON.parse(await fs.readFile(dest+'.meta','utf8')); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      return { ...metadata, id, bytes: await captureBytes(dest) };
    },
    async ack(id) {
      if (!validId(id)) throw new Error('Invalid capture ID.');
      await fs.rm(path.join(folder, id+'.png'), { force: true });
      await fs.rm(path.join(folder, id+'.png.meta'), { force: true });
    },
  };
}
module.exports = { makeCaptureStore, validId, describeFailure, deliveryTracker, MAX_CAPTURE_BYTES };
