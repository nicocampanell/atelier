'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const {EventEmitter} = require('node:events');

const windows = [];
class FakeWindow extends EventEmitter {
  constructor() {
    super();
    this.dead = false;
    this.webContents = Object.assign(new EventEmitter(), {send() {}, setWindowOpenHandler() {}, session: {setPermissionRequestHandler() {}}});
    windows.push(this);
  }
  setAlwaysOnTop() {} setVisibleOnAllWorkspaces() {} setIgnoreMouseEvents() {} setBounds() {} showInactive() {}
  loadFile() { return Promise.resolve(); }
  isDestroyed() { return this.dead; }
  destroy() { this.dead = true; this.emit('closed'); }
}
const display = {bounds: {x: 0, y: 0, width: 100, height: 100}, workArea: {x: 0, y: 0, width: 100, height: 100}};
const electron = {
  BrowserWindow: FakeWindow,
  ipcMain: {on() {}, handle() {}},
  screen: {getCursorScreenPoint: () => ({x: 0, y: 0}), getDisplayMatching: () => display, getDisplayNearestPoint: () => display},
  nativeImage: {}, systemPreferences: {getAnimationSettings: () => ({prefersReducedMotion: true})},
};
const load = Module._load;
Module._load = function (request, ...rest) { return request === 'electron' ? electron : load.call(this, request, ...rest); };
const {createNotch} = require('./notch-window.cjs');
Module._load = load;

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

test('an unattended error card yields to later cards', async () => {
  windows.length = 0;
  const notch = createNotch({source() {}, saveNote: async () => true, errorGraceMs: 20});
  notch.show({id: 'e1', error: 'Screenshot failed.'});
  notch.show({id: 's1', title: 'Saved'});
  assert.equal(windows.length, 1);
  await wait(60);
  assert.equal(windows[0].dead, true);
  assert.equal(windows.length, 2);
  assert.equal(windows[1].dead, false);
  notch.stop();
});

test('an error card with nothing waiting stays, and a saved card is never evicted', async () => {
  windows.length = 0;
  const notch = createNotch({source() {}, saveNote: async () => true, errorGraceMs: 20});
  notch.show({id: 'e1', error: 'Screenshot failed.'});
  await wait(60);
  assert.equal(windows[0].dead, false);
  notch.stop();
  windows.length = 0;
  const other = createNotch({source() {}, saveNote: async () => true, errorGraceMs: 20});
  other.show({id: 's1', title: 'Saved'});
  other.show({id: 's2', title: 'Saved too'});
  await wait(60);
  assert.equal(windows[0].dead, false);
  other.stop();
});
