'use strict';
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {validId} = require('./capture.cjs');

function webLink(value) {
  if (typeof value !== 'string' || value.length > 8192) return;
  try {
    const url = new URL(value);
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch { /* plain text */ }
}

function region(rect) {
  if (!rect || ![rect.x,rect.y,rect.width,rect.height].every(Number.isFinite)) return;
  const [x,y,width,height] = [rect.x,rect.y,rect.width,rect.height].map(Math.round);
  if (width < 2 || height < 2 || width*height > 40_000_000) return;
  return {x,y,width,height};
}

function selectionStore(folder, nativeImage) {
  const file = id => {
    if (!validId(id)) throw new Error('Invalid capture ID');
    return path.join(folder, id+'.json');
  };
  async function stage(item) {
    const target = file(item.id);
    const tmp = target+'.part';
    try {
      await fs.writeFile(tmp, JSON.stringify(item), {flag:'wx',mode:0o600});
      await fs.rename(tmp,target);
      return item;
    } finally { await fs.rm(tmp,{force:true}); }
  }
  async function save(input) {
    const {value,kind} = input;
    if (typeof value !== 'string' || !value.trim() || value.length > 100000) throw new Error('Invalid selection');
    const item = {id:randomUUID(),source:input.source?.slice(0,128) || 'Mac',rect:region(input.rect)};
    if (kind === 'file') {
      if (!path.isAbsolute(value)) throw new Error('Invalid file');
      const stat = await fs.lstat(value);
      if (!stat.isFile() && !stat.isDirectory()) throw new Error('Select a file or folder');
      const title = path.basename(value);
      const url = pathToFileURL(value).href;
      if (stat.isFile() && stat.size <= 25*1024*1024 && /\.(png|jpe?g|webp|gif|tiff?|heic)$/i.test(title)) {
        const image = nativeImage.createFromPath(value);
        if (!image.isEmpty()) {
          const png = image.toPNG();
          if (png.length <= 25*1024*1024) return stage({...item,title,url,kind:'image',png:png.toString('base64')});
        }
      }
      return stage({...item,title,url,kind:'link'});
    }
    const link = webLink(value.trim());
    if (link) return stage({...item,kind:'link',url:link,title:input.title || new URL(link).hostname,text:link});
    if (kind !== 'text') throw new Error('Unsupported selection');
    return stage({...item,kind:'note',url:webLink(input.url),title:value.trim().slice(0,90),text:value});
  }
  return {
    save,
    async pending() {
      const names = await fs.readdir(folder);
      return names.filter(n=>n.endsWith('.json') && validId(n.slice(0,-5))).map(n=>n.slice(0,-5));
    },
    async read(id) {
      const target = file(id);
      const stat = await fs.lstat(target);
      if (!stat.isFile() || stat.size > 36*1024*1024) throw new Error('Invalid staged data');
      const item = JSON.parse(await fs.readFile(target,'utf8'));
      if (item.id !== id || !['link','note','image'].includes(item.kind)) throw new Error('Invalid metadata');
      return item;
    },
    async ack(id) { await fs.rm(file(id),{force:true}); }
  };
}
module.exports = {selectionStore,webLink,region};
