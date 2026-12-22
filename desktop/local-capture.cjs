'use strict';

// Hit-test only the focused Atelier renderer. Never inspect another app's DOM.
function targetAt(x, y) {
  const hit = document.elementFromPoint(x, y);
  if (!hit || hit.closest('input,textarea,[contenteditable=true]')) return null;
  const selection = window.getSelection();
  if (selection && !selection.isCollapsed && selection.rangeCount &&
      Array.from(selection.getRangeAt(0).getClientRects()).some(r=>x>=r.left && x<r.right && y>=r.top && y<r.bottom)) {
    return {text:selection.toString().slice(0,20000)};
  }
  const target = hit.closest('.block__card,[data-block],[data-tile],img,video,figure,a[href]');
  if (!target) return null;
  const r = target.getBoundingClientRect();
  return {x:r.x,y:r.y,width:r.width,height:r.height};
}

async function localCapture(win, box, point) {
  if (!win || win.isDestroyed() || !win.isVisible() || !box) return;
  const bounds = win.getContentBounds();
  const x = box.x - bounds.x, y = box.y - bounds.y;
  if (x < 0 || y < 0 || x + box.width > bounds.width || y + box.height > bounds.height) return;
  const contents = win.webContents;
  if (!contents.getURL().startsWith('atelier://app/')) return;
  let crop = {x,y,width:box.width,height:box.height};
  if (point) {
    const zoom = contents.getZoomFactor();
    const target = await contents.executeJavaScript(`(${targetAt.toString()})(${x/zoom},${y/zoom})`);
    if (!target) return {unsupported:true};
    if (target.text) return {text:target.text};
    const left = Math.max(0,Math.floor(target.x*zoom));
    const top = Math.max(0,Math.floor(target.y*zoom));
    const right = Math.min(bounds.width,Math.ceil((target.x+target.width)*zoom));
    const bottom = Math.min(bounds.height,Math.ceil((target.y+target.height)*zoom));
    crop = {x:left,y:top,width:right-left,height:bottom-top};
  }
  if (!(crop.width>0 && crop.height>0)) return {unsupported:true};
  const image = await contents.capturePage(crop);
  if (image.isEmpty()) throw new Error('Empty preview');
  return {png:image.toPNG(),rect:{...crop,x:crop.x+bounds.x,y:crop.y+bounds.y}};
}
module.exports = {localCapture};
