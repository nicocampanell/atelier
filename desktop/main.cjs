'use strict';
const { app, BrowserWindow, dialog, globalShortcut, ipcMain, Menu, protocol, session } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const { setupCapture } = require('./capture-controller.cjs');
const CONTENT_TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf', '.wasm': 'application/wasm' };


const root = app.isPackaged ? path.join(app.getAppPath(), 'renderer') : path.join(__dirname, '../web/dist-desktop');
if (!app.isPackaged && process.env.ATELIER_PROFILE) app.setPath('userData', path.resolve(process.env.ATELIER_PROFILE));
protocol.registerSchemesAsPrivileged([{ scheme: 'atelier', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);
let mainWindow;
let controller;

function trusted(event) {
  return !!mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents && event.senderFrame === event.sender.mainFrame && event.senderFrame.url.startsWith('atelier://app/');
}
async function prepareModel(item) {
  item.enabled = false;
  item.label = 'Preparing local search…';
  try {
    await require('./embed.cjs').embed({op:'prepare'});
    mainWindow?.webContents.send('atelier:retry-index');
    await dialog.showMessageBox({message:'EmbeddingGemma 2 is ready', detail:'Atelier will index your references on this Mac. You can keep working while it finishes.'});
  } catch {
    await dialog.showMessageBox({type:'warning',message:'Could not prepare local search',detail:'Check your connection and available disk space, then choose Set Up Local Search again. Keyword search still works.'});
  } finally {
    item.enabled = true;
    item.label = 'Set Up Local Search…';
  }
}
async function createWindow(background = false) {
  controller.reset();
  mainWindow = new BrowserWindow({ width: 1440, height: 960, minWidth: 720, minHeight: 500, show: false, backgroundColor: '#f5f4f2', webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true } });
  const wc = mainWindow.webContents;
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', (event, url) => { if (!url.startsWith('atelier://app/')) event.preventDefault(); });
  wc.on('did-start-navigation', (_event, _url, _inPlace, isMainFrame) => { if (isMainFrame) controller.reset(); });
  mainWindow.on('closed', () => { controller.reset(); mainWindow = undefined; });
  if (!background) mainWindow.once('ready-to-show', () => mainWindow?.show());
  await mainWindow.loadURL('atelier://app/index.html');
}
app.whenReady().then(async () => {
  controller = await setupCapture({ trusted, getWindow:()=>mainWindow, ensureWindow:()=>createWindow(true) });
  protocol.handle('atelier', async (request) => {
    const url = new URL(request.url);
    if (url.hostname !== 'app' || url.search || url.hash) return new Response('Not found', { status: 404 });
    let relative;
    try { relative = decodeURIComponent(url.pathname); } catch { return new Response('Bad request', { status: 400 }); }
    if (relative.includes('\\') || relative.split('/').some(part => part === '..' || part === '.')) return new Response('Forbidden', { status: 403 });
    const target = path.resolve(root, '.' + relative);
    if (!target.startsWith(root + path.sep)) return new Response('Forbidden', { status: 403 });
    try {
      const [realRoot, realTarget] = await Promise.all([fs.realpath(root), fs.realpath(target)]);
      if (!realTarget.startsWith(realRoot + path.sep)) return new Response('Forbidden', { status: 403 });
      const bytes = await fs.readFile(realTarget);
      return new Response(bytes, { headers: {
        'Content-Type': CONTENT_TYPES[path.extname(realTarget).toLowerCase()] || 'application/octet-stream',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-src 'none'; form-action 'none'",
      } });
    } catch (error) {
      return new Response('Not found', { status: 404 });
    }
  });
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: !/^(atelier:|blob:|data:)/.test(details.url) });
  });
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  ipcMain.handle('atelier:embed', async (event, input) => { if (!trusted(event) || input?.op === 'prepare') throw new Error('Not authorized'); return require('./embed.cjs').embed(input); });
  Menu.setApplicationMenu(Menu.buildFromTemplate([{ label: 'Atelier', submenu: [{ role: 'about' }, { label:'Set Up Local Search…', click: async item => {
    const answer = await dialog.showMessageBox({message:'Prepare local search?',detail:'Verify the full 740M EmbeddingGemma 2 model and download missing files from Hugging Face (about 520 MB). Your references stay on this Mac.',buttons:['Continue','Cancel'],cancelId:1});
    if (answer.response === 0) await prepareModel(item);
  } }, { type: 'separator' }, { role: 'quit' }] }, controller.menu, { role: 'editMenu' }, { role: 'viewMenu' }, { role: 'windowMenu' }]));
  await createWindow();
  app.on('activate', () => { if (!mainWindow) void createWindow(); else mainWindow.show(); });
}).catch(error => { console.error('Unable to start Atelier:', error); app.quit(); });
app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
