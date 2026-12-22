'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('atelierDesktop', Object.freeze({
  onCapture(callback) {
    if (typeof callback !== 'function') throw new TypeError('A capture callback is required.');
    const listener = (_event, value) => callback(value);
    ipcRenderer.on('atelier:capture', listener);
    ipcRenderer.send('atelier:capture-ready');
    return () => ipcRenderer.removeListener('atelier:capture', listener);
  },
  onThought(callback) {
    const listener = async (_event, request) => {
      let ok = false;
      try { ok = await callback({id: request.id, note: request.note}); }
      finally { ipcRenderer.send('atelier:thought-result', request.key, ok === true); }
    };
    ipcRenderer.on('atelier:thought', listener);
    return () => ipcRenderer.removeListener('atelier:thought', listener);
  },
  revealFile(id) { ipcRenderer.send('atelier:reveal-file', id); },
  openLink(url) { ipcRenderer.send('atelier:open-link', url); },
  failCapture(id) { ipcRenderer.send('atelier:capture-failed', id); },
  onRetryIndex(callback) {
    ipcRenderer.on('atelier:retry-index', () => callback());
  },
  captureRegion() { ipcRenderer.send('atelier:capture-region'); },
  ackCapture(id) { ipcRenderer.send('atelier:capture-ack', id); },
  embed(input) { return ipcRenderer.invoke('atelier:embed', input); },
}));

// The global listener cannot observe Option before macOS grants access.
// Keep a focused-window fallback, cancelling any chord or Option-drag.
let selectorActive = false;
ipcRenderer.on('atelier:selector-active', (_event, active) => { selectorActive = active; });
let optionKey, previousRelease;
function cancelOption() {
  optionKey = undefined;
  previousRelease = undefined;
}
for (const event of ['pointerdown', 'wheel', 'blur', 'compositionstart']) {
  window.addEventListener(event, cancelOption, true);
}
window.addEventListener('keydown', event => {
  if (selectorActive && event.isTrusted && event.key === 'Escape') {
    selectorActive = false;
    event.preventDefault();
    event.stopImmediatePropagation();
    ipcRenderer.send('atelier:cancel-selector');
    return cancelOption();
  }
  if (!event.isTrusted || event.key !== 'Alt' || event.ctrlKey || event.shiftKey ||
      event.metaKey || event.repeat || event.isComposing || event.target?.type === 'password') {
    return cancelOption();
  }
  optionKey = event.code;
}, true);
window.addEventListener('keyup', event => {
  if (!event.isTrusted || !optionKey || event.code !== optionKey || event.altKey ||
      event.ctrlKey || event.shiftKey || event.metaKey) return cancelOption();
  optionKey = undefined;
  if (previousRelease !== undefined && event.timeStamp - previousRelease <= 550) {
    previousRelease = undefined;
    ipcRenderer.send('atelier:select-element');
  } else {
    previousRelease = event.timeStamp;
  }
}, true);
