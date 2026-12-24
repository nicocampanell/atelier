'use strict';
const {BrowserWindow, ipcMain, screen, nativeImage, systemPreferences} = require('electron');
const path = require('node:path');

exports.createNotch = function createNotch({source,saveNote,errorGraceMs=5000}) {
  const queue = [];
  let panel, current, closing, evict;
  const owns = e => panel && !panel.isDestroyed() && e.sender === panel.webContents && e.senderFrame === panel.webContents.mainFrame;
  // An error card has no note field, so it is safe to close once other cards wait behind it.
  function yieldError() {
    if (!current?.error || !queue.length || evict) return;
    const win = panel;
    evict = setTimeout(()=>{evict=undefined;if(win&&!win.isDestroyed()&&panel===win&&current?.error)win.destroy()},errorGraceMs);
  }
  function next() {
    if (current || !queue.length) return;
    current = queue.shift();
    const {rect,bytes,...entry} = current;
    const pointer = screen.getCursorScreenPoint();
    const display = rect ? screen.getDisplayMatching(rect) : screen.getDisplayNearestPoint(pointer);
    const {bounds,workArea} = display;
    const relative = rect && {...rect,x:rect.x-bounds.x,y:rect.y-bounds.y};
    panel = new BrowserWindow({
      ...bounds,frame:false,transparent:true,show:false,hasShadow:false,skipTaskbar:true,
      movable:false,resizable:false,fullscreenable:false,enableLargerThanScreen:true,
      type:'panel',acceptFirstMouse:true,backgroundColor:'#00000000',
      webPreferences:{preload:path.join(__dirname,'notch-preload.cjs'),sandbox:true,
        contextIsolation:true,nodeIntegration:false,partition:'atelier-notch',backgroundThrottling:false}
    });
    const win = panel;
    win.setAlwaysOnTop(true,'status');
    win.setVisibleOnAllWorkspaces(true,{visibleOnFullScreen:true,skipTransformProcessType:true});
    win.setIgnoreMouseEvents(true,{forward:true});
    win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
    win.webContents.on('will-navigate',e=>e.preventDefault());
    win.webContents.session.setPermissionRequestHandler((_wc,_p,cb)=>cb(false));
    win.once('closed',()=>{
      clearTimeout(closing);
      clearTimeout(evict);
      evict = undefined;
      current = panel = undefined;
      next();
      yieldError();
    });
    win.webContents.once('render-process-gone',()=>{if(!win.isDestroyed())win.destroy()});
    win.loadFile(path.join(__dirname,'notch.html')).then(()=>{
      if (win.isDestroyed()) return;
      const top = Math.max(30,workArea.y - bounds.y) + 6;
      let image, imageSize;
      if (bytes) {
        const original = nativeImage.createFromBuffer(bytes);
        if (!original.isEmpty()) {
          const {width,height} = original.getSize();
          const scale = Math.min(1,660 / Math.max(width,height));
          const thumb = original.resize({width:Math.max(1,Math.round(width * scale))});
          image = thumb.toDataURL();
          imageSize = thumb.getSize();
        }
      }
      win.setBounds(bounds);
      win.showInactive();
      win.webContents.send('notch:show',{...entry,image,imageSize,rect:relative,top,reducedMotion:systemPreferences.getAnimationSettings().prefersReducedMotion});
    }).catch(()=>{if(!win.isDestroyed())win.destroy()});
  }
  ipcMain.on('notch:pointer',(e,active)=>{
    if(owns(e)) panel.setIgnoreMouseEvents(!active,{forward:true});
  });
  ipcMain.on('notch:focus',e=>{if(owns(e))panel.focus()});
  ipcMain.on('notch:source',e=>{if(owns(e))void source(current)});
  ipcMain.handle('notch:finish',async (e,p)=>{
    if(!owns(e) || p?.id!==current.id || typeof p.note!=='string' || p.note.length>20000) return false;
    const win=panel;
    if (p.note && !await saveNote(current.id,p.note)) return false;
    if (panel===win) closing=setTimeout(()=>{if(!win.isDestroyed())win.destroy()},1200);
    return true;
  });
  ipcMain.on('notch:closed',(e,id)=>{if (owns(e) && id===current.id) panel.destroy()});
  return {
    show(item) {
      if (item.id===current?.id || queue.some(entry=>entry.id===item.id)) return;
      queue.push(item);
      next();
      yieldError();
    },
    focus(){ if(panel){panel.focus();panel.webContents.send('notch:edit')} },
    stop(){queue.length=0;panel?.destroy()}
  };
};
