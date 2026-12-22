'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { makeCaptureStore } = require('./capture.cjs');
const PNG = Buffer.from('89504e470d0a1a0a00000000', 'hex');

test('captured bytes remain pending across store instances until acknowledged', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'atelier-capture-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const store = makeCaptureStore(dir);
  await store.init();
  const item = await store.create(file => fs.writeFile(file, PNG));
  assert.deepEqual(item.bytes, PNG);
  const restarted = makeCaptureStore(dir);
  assert.deepEqual(await restarted.pending(), [item.id]);
  assert.deepEqual((await restarted.read(item.id)).bytes, PNG);
  await restarted.ack(item.id);
  assert.deepEqual(await restarted.pending(), []);
});

test('cancellation and invalid data leave no staged item and cannot escape the store', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'atelier-capture-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const store = makeCaptureStore(dir);
  await store.init();
  assert.equal(await store.create(async () => {}), null);
  await assert.rejects(store.create(file => fs.writeFile(file, 'not an image')));
  await assert.rejects(store.ack('../secret'));
  assert.deepEqual(await fs.readdir(dir), []);
});

test('picker failure removes temporary file and propagates', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'atelier-capture-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const store = makeCaptureStore(dir);
  await store.init();
  await assert.rejects(store.create(async file => { await fs.writeFile(file, PNG); throw Error('picker failed'); }), /picker failed/);
  assert.deepEqual(await fs.readdir(dir), []);
});

test('pending web photos retain attribution and geometry through a restart', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'atelier-web-photo-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const metadata = {source:'Safari',url:'https://example.org/page',rect:{x:1,y:2,width:80,height:40}};
  const {id} = await makeCaptureStore(dir).create(file => fs.writeFile(file, PNG), metadata);
  const restarted = makeCaptureStore(dir);
  assert.deepEqual(await restarted.read(id), {...metadata, id, bytes:PNG});
  await restarted.ack(id);
  assert.deepEqual(await fs.readdir(dir), []);
});

test('captures over 25 MB fail with a distinct code and message', async t => {
  const { describeFailure, MAX_CAPTURE_BYTES } = require('./capture.cjs');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'atelier-capture-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const store = makeCaptureStore(dir);
  await store.init();
  const big = Buffer.concat([PNG, Buffer.alloc(MAX_CAPTURE_BYTES)]);
  const err = await store.create(file => fs.writeFile(file, big)).catch(e => e);
  assert.equal(err.code, 'CAPTURE_TOO_LARGE');
  assert.deepEqual(await store.pending(), []);
  const failure = describeFailure(err);
  assert.equal(failure.code, 'capture_too_large');
  assert.match(failure.message, /smaller region/);
  assert.doesNotMatch(failure.message, /Capture Access/);
  assert.equal(describeFailure({ code: 'ENOSPC' }).code, 'disk_full');
  assert.equal(describeFailure({ killed: true }).code, 'capture_timeout');
  assert.equal(describeFailure(new Error('x')).code, 'capture_failed');
});

test('a late successful ack after a failure is accepted exactly once', () => {
  const { deliveryTracker } = require('./capture.cjs');
  const t = deliveryTracker();
  t.send('a', { entry: 1 });
  assert.equal(t.fail('a'), true);
  assert.equal(t.has('a'), false); // Retry Pending Captures may redeliver
  assert.equal(t.fail('zzz'), false);
  assert.deepEqual(t.settle('a'), { entry: 1 });
  assert.equal(t.settle('a'), undefined);
  assert.equal(t.settle('never-sent'), undefined);
  t.send('b', 1); t.fail('b'); t.send('b', 2); // redelivered
  assert.equal(t.settle('b'), 2);
  assert.equal(t.settle('b'), undefined);
  t.send('c', 1); t.fail('c'); t.clear();
  assert.equal(t.settle('c'), undefined);
});
