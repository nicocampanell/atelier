'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const native = require('./atelier-access.node');

test('bridge rejects malformed coordinates and exposes screen request', () => {
  assert.equal(typeof native.requestScreen, 'function');
  assert.throws(() => native.resolve(0), TypeError);
  assert.throws(() => native.resolve(0, Infinity), TypeError);
  assert.throws(() => native.resolve('0', 1), TypeError);
  assert.throws(() => native.resolve(0, 1, 2), TypeError);
});

test('bridge returns denied permission without reading a selection', async (t) => {
  const result = spawnSync(path.join(__dirname,'atelier-capture'), ['--status'], {encoding:'utf8'});
  assert.equal(result.status, 0);
  const status = JSON.parse(result.stdout);
  if (status.accessibility) return t.skip('Accessibility is granted; avoid reading personal selections.');
  const values = await Promise.all([native.resolve(), native.resolve(50, 50)]);
  for (const value of values) assert.deepEqual(JSON.parse(value), {event:'unavailable', reason:'accessibility_permission'});
});
