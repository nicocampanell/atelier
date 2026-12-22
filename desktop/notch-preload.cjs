'use strict';
const { contextBridge, ipcRenderer } = require('electron');
ipcRenderer.on('notch:edit', () => document.getElementById('thought')?.focus());
contextBridge.exposeInMainWorld('notch', {
  onShow: fn => { ipcRenderer.on('notch:show', (_e,payload) => fn(payload)); },
  interactive: active => ipcRenderer.send('notch:pointer', active === true),
  focus: () => ipcRenderer.send('notch:focus'),
  openSource: () => ipcRenderer.send('notch:source'),
  finish: payload => ipcRenderer.invoke('notch:finish', payload),
  closed: id => ipcRenderer.send('notch:closed',id)
});
