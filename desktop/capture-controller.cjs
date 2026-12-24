'use strict';
const {app, dialog, globalShortcut, ipcMain, nativeImage, shell, systemPreferences, screen, clipboard} = require('electron');
const {spawn,execFile} = require('node:child_process');
const run = require('node:util').promisify(execFile);
const {createInterface} = require('node:readline');
const path = require('node:path');
const fs = require('node:fs/promises');
const {randomUUID} = require('node:crypto');
const {fileURLToPath} = require('node:url');
const {makeCaptureStore,validId,describeFailure,deliveryTracker} = require('./capture.cjs');
const {selectionStore,webLink,region} = require('./selection.cjs');
const {localCapture} = require('./local-capture.cjs');
const {createNotch} = require('./notch-window.cjs');
const {captureFigma} = require('./figma-capture.cjs');

exports.setupCapture = async ({trusted,getWindow,ensureWindow}) => {
  const folder = path.join(app.getPath('userData'),'pending-captures');
  const files = path.join(app.getPath('userData'),'capture-sources');
  const shots = makeCaptureStore(folder);
  const selections = selectionStore(folder,nativeImage);
  await shots.init();
  await fs.mkdir(files,{recursive:true,mode:0o700});
  const helper = path.join(__dirname,'native','atelier-capture');
  const accessBridge = () => require('./native/atelier-access.node');
  const appAX = () => systemPreferences.isTrustedAccessibilityClient(false);
  const appScreen = () => systemPreferences.getMediaAccessStatus('screen') === 'granted';
  const inflight = deliveryTracker(), replies = new Map();
  let ready = false, picking = false, monitor, selector;
  let listening = false, quitting = false, reconnect, shortcut = false, figmaPending = false;
  const monitoring = !process.argv.includes('--no-capture-monitor');
  let access = {}, lastFailure, checking = false;
  const statusPath = path.join(app.getPath('userData'),'capture-status.json');
  let statusWrite = Promise.resolve();
  function report() {
    // Only capability flags, never key events, source URLs, titles or captured content.
    const state = {pid:process.pid, listening, shortcut, accessibility:appAX(),helperAccessibility:access.accessibility,
      inputMonitoring:access.inputMonitoring, screenRecording:appScreen(),helperScreen:access.screenRecording,
      screen:systemPreferences.getMediaAccessStatus('screen'), lastFailure};
    statusWrite = statusWrite.then(()=>fs.writeFile(statusPath, JSON.stringify(state), {mode:0o600})).catch(()=>{});
  }
  async function permissions(flag='--status') {
    const {stdout} = await run(helper,[flag],{timeout:flag==='--status'?5000:120000});
    access = JSON.parse(stdout);
    report();
    return access;
  }
  async function showAccess() {
    if (checking) return;
    checking = true;
    try {
      const info = await permissions();
      const label = ok => ok ? 'Allowed' : 'Off';
      const detail = [
        'Double Option: ' + (listening ? 'Listening in all apps' : 'Atelier only'),
        'Input Monitoring: ' + label(info.inputMonitoring),
        'Accessibility (Atelier): ' + label(appAX()),
        'Screen Recording (Atelier): ' + label(appScreen()),
        '',
        'Input Monitoring enables the shortcut across apps. Accessibility identifies clicked items. Screen Recording saves screenshots.',
        'If an enabled permission still shows Off, select this copy of Atelier in System Settings and reopen the app.'
      ].join('\n');
      const {response} = await dialog.showMessageBox({message:'Capture access', detail,
        buttons:['Done','Enable Selection Capture…','Enable Screen Recording…','Privacy Settings…'],cancelId:0});
      if (response === 1) await once('--request');
      if (response === 2) await enableScreen();
      if (response === 3) await shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy');
    } catch { error('Could not check capture access. Reopen Atelier and try again.'); }
    finally { checking=false; }
  }
  async function enableScreen() {
    if (appScreen() || accessBridge().requestScreen()) return true;
    const {response} = await dialog.showMessageBox({message:'Allow screen recording for Atelier',
      detail:'In Privacy & Security → Screen & System Audio Recording, enable this copy of Atelier. Quit and reopen Atelier if macOS asks, then try the capture again.',
      buttons:['Open Settings','Cancel'], cancelId:1});
    if (response===0) await shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture');
    return false;
  }
  const reveal = async id => {
    if (!validId(id)) return;
    try {
      const url = await fs.readFile(path.join(files,id),'utf8');
      const file = fileURLToPath(url);
      await fs.access(file);
      shell.showItemInFolder(file);
    } catch { error('The original file is no longer available at this location.'); }
  };
  const open = url => {
    const href = webLink(url);
    if (href) void shell.openExternal(href).catch(()=>error('Could not open this link.'));
  };
  const notch = createNotch({
    source: ({id,url}) => url?.startsWith('file:') ? reveal(id) : open(url),
    saveNote(id,note) {
      if (!ready || !getWindow()) return false;
      return new Promise(resolve=>{
        const key=randomUUID();
        const timer=setTimeout(()=>{replies.delete(key);resolve(false)},10000);
        replies.set(key,ok=>{clearTimeout(timer);replies.delete(key);resolve(ok)});
        getWindow().webContents.send('atelier:thought',{id,note,key});
      });
    }
  });
  function error(message) { notch.show({id:randomUUID(),error:message}); }
  async function deliver() {
    if (!getWindow()) await ensureWindow();
    if (!ready || !getWindow()) return;
    for (const store of [shots,selections]) {
      for (const id of await store.pending()) {
        if (inflight.has(id)) continue;
        try {
          const {png,...item} = await store.read(id);
          if (inflight.has(id) || !ready || !getWindow()) continue;
          if (png) item.bytes = Buffer.from(png,'base64');
          if (item.url?.startsWith('file:')) await fs.writeFile(path.join(files,id),item.url,{mode:0o600});
          const entry = item;
          inflight.send(id,{store,entry});
          getWindow().webContents.send('atelier:capture',entry);
        } catch(e) {
          if(e.code!=='ENOENT') error('Could not load a pending capture. Choose Retry Pending Captures.');
        }
      }
    }
  }
  ipcMain.on('atelier:capture-ready',e=>{if(trusted(e)){ready=true;void deliver()}});
  ipcMain.on('atelier:capture-ack',(e,id)=>{
    if (!trusted(e)) return;
    const sent=inflight.settle(id);
    if (!sent) return;
    const {store,entry}=sent;
    void store.ack(id).catch(()=>error('The item was saved, but its pending copy could not be removed.'));
    notch.show({...entry,title:entry.title || 'Screenshot',kind:entry.kind || 'image'});
  });
  ipcMain.on('atelier:capture-failed',(e,id)=>{
    if (trusted(e) && inflight.fail(id)) error('Could not save. Check disk space and choose Capture → Retry Pending Captures.');
  });
  ipcMain.on('atelier:thought-result',(e,key,ok)=>{if(trusted(e))replies.get(key)?.(ok===true)});
  ipcMain.on('atelier:reveal-file',(e,id)=>{if(trusted(e))void reveal(id)});
  ipcMain.on('atelier:open-link',(e,url)=>{if(trusted(e))open(url)});

  async function capture(rect, details={}, png) {
    if (picking) return;
    picking=true;
    try {
      if (!png && !await enableScreen()) {
        lastFailure = 'screen_permission';
        report();
        return;
      }
      const box=region(rect);
      if (rect && !box) throw new Error('Invalid region');
      const item=await shots.create(async dest=>{
        if (png) return fs.writeFile(dest,png,{mode:0o600});
        const mode=box ? ['-R'+[box.x,box.y,box.width,box.height].join(',')] : ['-i'];
        try {await run('/usr/sbin/screencapture',[...mode,'-x','-t','png',dest],{timeout:120000})}
        catch(err){if (!box && err.code===1 && !err.killed)return;throw err}
      },{...details,rect:box});
      if (!item) {
        if (box) throw new Error('Missing screenshot');
        return;
      }
      if (nativeImage.createFromBuffer(item.bytes).isEmpty()) {
        await shots.ack(item.id);
        throw new Error('Invalid capture');
      }
      await deliver();
      lastFailure = undefined;
      report();
    } catch (err) {
      const failure = describeFailure(err);
      lastFailure = failure.code;
      report();
      error(failure.message);
    }
    finally {picking=false}
  }
  async function accept(input) {
    try {
      if(input.kind==='image'){
        const rect=region(input.rect);
        if(rect){
          const {bounds}=screen.getDisplayMatching(rect);
          const x=Math.max(bounds.x,rect.x), y=Math.max(bounds.y,rect.y);
          const visible={x,y,width:Math.min(rect.x+rect.width,bounds.x+bounds.width)-x,height:Math.min(rect.y+rect.height,bounds.y+bounds.height)-y};
          return capture(visible,{source:input.source,url:webLink(input.url)||webLink(input.value),title:'Web image'});
        }
        if (!webLink(input.value)) return capture();
        input={...input,kind:'url'};
      }
      await selections.save(input);
      await deliver();
    } catch {error('Could not save this selection. Try copying it and choose Capture → Capture Clipboard.')}
  }
  function handle(message) {
    if(message.event==='select') return selectElement();
    if(message.event==='selection') void accept(message.selection);
    if(message.event==='region') void capture(message.rect);
    if(message.event==='unavailable') {
      if (message.reason==='no_supported_selection') void capture();
      else if (message.reason === 'accessibility_permission') error('Atelier cannot read this item. Drag to capture a region, or check Accessibility in Capture → Capture Access.');
      else if (message.reason === 'secure_field') error('Capture is disabled for secure text fields.');
      else error('Could not identify that element. Double-tap Option and drag around it instead.');
    }
  }
  async function resolveSelection(point) {
    const raw = point ? await accessBridge().resolve(point.x,point.y) : await accessBridge().resolve();
    const result = JSON.parse(raw);
    if (result.reason === 'accessibility_permission') {
      lastFailure = 'accessibility_permission';
      report();
    }
    handle(result);
  }
  async function selected(message, host) {
    try {
      if (message.event === 'figma') {
        figmaPending = true;
        try {
          const png = await captureFigma();
          await capture(message.rect,{source:'Figma',title:'Figma frame'},png);
        } catch (failure) {
          if (failure.code === 'CAPTURE_TOO_LARGE') return error('That frame is over 25 MB. Capture a smaller frame or region.');
          if (failure.code === 'FIGMA_NO_IMAGE') return error('Select a frame in Figma and try again. Use Capture Region if Figma can’t export it.');
          error('Turn on the desktop MCP server in Figma’s Dev Mode, then try again. You can also use Capture Region.');
        } finally { figmaPending = false; }
        return;
      }
      const point = message.event === 'point';
      if ((point || message.event === 'region') && host && host === getWindow()?.webContents) {
        const local = await localCapture(getWindow(),message.rect,point);
        if (local?.unsupported) return error('Click a canvas item, or double-tap Option and drag around a region.');
        if (local?.text) return accept({kind:'text',value:local.text,source:'Atelier'});
        if (local?.png) return capture(local.rect,{source:'Atelier',title:'Canvas capture'},local.png);
      }
      if (point) return await resolveSelection(message.rect);
      handle(message);
    } catch {
      error('Could not read this item. Double-tap Option and drag around it instead.');
    }
  }
  function finishSelector(session) {
    if (selector !== session) return false;
    selector = undefined;
    clearTimeout(session.timer);
    if (session.host && !session.host.isDestroyed()) session.host.send('atelier:selector-active',false);
    return true;
  }
  function cancelSelector() {
    if (!selector) return;
    if (selector.child === monitor) {
      monitor.stdin.write('cancel\n');
    } else {
      const session = selector;
      session.child.kill();
      finishSelector(session);
    }
  }
  function selectElement(forceElements = false) {
    if (selector || picking || figmaPending || quitting) return;
    const testing = process.argv.includes('--no-capture-monitor') && process.argv.includes('--test-cancel-selector');
    // Keep keyboard focus in Atelier. A key NSPanel can leave the window
    // without a first responder after it closes, losing the next Option pair.
    const host = getWindow()?.isFocused() ? getWindow().webContents : undefined;
    if (listening && monitor) {
      const session = {child:monitor,host,timer:setTimeout(cancelSelector,120000)};
      selector = session;
      if (host) host.send('atelier:selector-active',true);
      monitor.stdin.write(host ? 'select-keep-focus\n' : forceElements ? 'select-element\n' : 'select\n');
      return;
    }
    const args = host ? ['--select','--keep-focus'] : ['--select'];
    const child = spawn(helper,args,{stdio:['ignore','pipe','ignore'],timeout:120000});
    const session = {child,host};
    selector = session;
    if (host) host.send('atelier:selector-active',true);
    const failed = () => {
      if (!finishSelector(session) || quitting) return;
      error('Could not open Select element. Use Capture → Capture Region.');
    };
    child.once('error',failed);
    child.once('close',(_code,signal)=>{
      if (testing) console.log('Atelier selector cancelled');
      if (signal === 'SIGTERM') finishSelector(session);
      else failed();
    });
    createInterface({input:child.stdout}).on('line', line=>{
      if (selector !== session || quitting) return;
      let message;
      try { message = JSON.parse(line); } catch { child.kill(); return failed(); }
      if (message.event === 'ready') {
        if (testing) console.log('Atelier selector visible');
        return;
      }
      // Allow another pair as soon as the panel dismisses, even during helper teardown.
      if (finishSelector(session)) void selected(message,host);
    });
  }
  ipcMain.on('atelier:cancel-selector', e => {
    if (trusted(e)) cancelSelector();
  });
  ipcMain.on('atelier:select-element', e => {
    if (trusted(e) && getWindow()?.isFocused()) void selectElement();
  });
  function watch() {
    if (!monitoring || quitting || monitor) return;
    clearTimeout(reconnect);
    const child = spawn(helper,[],{stdio:['pipe','pipe','ignore']});
    monitor=child;
    child.stdin.on('error', () => child.kill());
    child.once('close', () => {
      if (monitor !== child) return;
      const wasListening = listening;
      listening = false;
      if (selector?.child === child) finishSelector(selector);
      monitor = undefined;
      if (quitting) return;
      report();
      // An interrupted listener gets a fresh process. A denied grant must
      // be checked again even when System Settings remains in the foreground.
      reconnect = setTimeout(watch,wasListening ? 1000 : 30000);
    });
    child.on('error',()=>{lastFailure='helper_start_failed';report()});
    createInterface({input:child.stdout}).on('line',line=>{
      if(child!==monitor)return;
      try {
        const message = JSON.parse(line);
        if (message.event === 'ready') {
          listening = true;
          lastFailure = undefined;
          report();
        } else if (message.event === 'armed') {
          return;
        } else if (message.event === 'permission') {
          access = message;
          report();
        } else if (selector?.child === child && ['point','region','figma','cancelled','unavailable'].includes(message.event)) {
          const session = selector;
          if (finishSelector(session)) void selected(message,session.host);
        } else if (message.event === 'unavailable') {
          lastFailure = message.reason;
          report();
        } else handle(message);
      } catch {error('Could not read the selected item.')}
    });
  }
  async function once(flag) {
    try {
      if (flag === '--resolve') return await resolveSelection();
      systemPreferences.isTrustedAccessibilityClient(true);
      const result = await permissions('--request-input');
      watch();
      await dialog.showMessageBox({
        message:appAX() && result.inputMonitoring ? 'Selection permissions granted' : 'Finish enabling selection capture',
        detail:'Allow Input Monitoring for double Option across apps and Accessibility for clicking elements. For screenshots, choose Capture → Capture Access → Enable Screen Recording. Reopen Atelier if macOS asks.'
      });
    } catch {error('Could not access the capture helper. Try Capture Clipboard instead.')}
  }
  function paste() {
    const image=clipboard.readImage();
    if(!image.isEmpty())return capture(undefined,{title:'Clipboard image',source:'Clipboard'},image.toPNG());
    const value=clipboard.readText();
    if (value.trim())return accept({kind:'text',value,source:'Clipboard'});
    error('Copy an image, link or text first.');
  }
  ipcMain.on('atelier:capture-region',e=>{if(trusted(e))void capture()});
  if(monitoring){
    watch();
    app.on('browser-window-focus', (_event, win) => {
      if (win === getWindow()) watch();
    });
    shortcut = globalShortcut.register('Alt+Shift+E',()=>void selectElement(true));
    globalShortcut.register('Alt+Shift+R',()=>void capture());
    globalShortcut.register('Alt+Shift+S',()=>void once('--resolve'));
  }
  app.once('will-quit',()=>{quitting=true;clearTimeout(reconnect);clearTimeout(selector?.timer);monitor?.kill();if(selector?.child!==monitor)selector?.child.kill();notch.stop()});
  return {
    reset(){ready=false;inflight.clear()},
    menu:{label:'Capture',submenu:[
      {label:'Select Element',accelerator:'Alt+Shift+E',click:()=>void selectElement(true)},
      {label:'Capture Selection',accelerator:'Alt+Shift+S',click:()=>void once('--resolve')},
      {label:'Capture Region',accelerator:'Alt+Shift+R',click:()=>void capture()},
      {label:'Capture Clipboard',accelerator:'Cmd+Shift+V',click:()=>void paste()},
      {label:'Add a Thought',click:()=>notch.focus()},
      {type:'separator'},
      {label:'Capture Access…',click:()=>void showAccess()},
      {label:'Enable Selection Capture…',click:()=>void once('--request')},
      {label:'Retry Pending Captures',click:()=>void deliver()}
    ]}
  };
};
