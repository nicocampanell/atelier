const fs = require('node:fs'), os=require('node:os'), path=require('node:path'), crypto=require('node:crypto'), assert=require('node:assert/strict');
const {_electron}=require('playwright');
const profile=fs.mkdtempSync(path.join(os.tmpdir(),'atelier-independent-'));
const fixture=crypto.randomUUID(), note='Distinctive review finding independent fixture';
const application=path.resolve('desktop/out/Atelier-darwin-arm64/Atelier.app');
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const resources=path.join(application,'Contents/Resources/app');
const identity=Object.fromEntries(['main.cjs','preload.cjs','embed.cjs','inference.cjs','index-store.cjs','ai/index.mjs','ai/ensure.mjs','renderer/index.html'].map(f=>[f,sha(fs.readFileSync(path.join(resources,f)))]));
console.log(JSON.stringify({identity}));
(async()=>{
const bytes=await require(path.resolve('desktop/ai/node_modules/sharp'))({create:{width:180,height:80,channels:3,background:'#ebb231'}}).png().toBuffer();
fs.mkdirSync(path.join(profile,'pending-captures'));
fs.writeFileSync(path.join(profile,'pending-captures',fixture+'.png'),bytes);
for(let round=0;round<2;round++){
const app=await _electron.launch({executablePath:path.join(application,'Contents/MacOS/Atelier'),args:['--user-data-dir='+profile],env:{...process.env},timeout:30000});
try{
assert.equal(fs.realpathSync(await app.evaluate(({app})=>app.getPath('userData'))),fs.realpathSync(profile));
const w=await app.firstWindow();await w.waitForLoadState('domcontentloaded');
if(round===0){
const thought=w.getByRole('textbox',{ name:/What caught/ });await thought.waitFor({timeout:20000});
assert.equal(await thought.evaluate(el=>el===document.activeElement),true);
const button=w.getByRole('button',{name:'Save note',exact:true}); const box=await button.boundingBox(); assert(box.width>=24&&box.height>=24);
const visuals=await thought.evaluate(el=>({fg:getComputedStyle(el).color,bg:getComputedStyle(el).backgroundColor,font:getComputedStyle(el).fontFamily}));
console.log(JSON.stringify({round,thoughtFocus:true,saveButton:box,visuals}));await thought.fill(note);await button.click();
await w.waitForFunction(()=>!document.querySelector('#capture-thought'));await w.waitForTimeout(400);
}
const row=await w.evaluate(async id=>{const r=req=>new Promise((ok,fail)=>{req.onsuccess=()=>ok(req.result);req.onerror=()=>fail(req.error)});const db=await r(indexedDB.open('atelier'));const ref=await r(db.transaction('refs').objectStore('refs').get(id));const orig=await r(db.transaction('blobs').objectStore('blobs').get(id+':orig'));return {body:ref?.body,original:orig?Array.from(new Uint8Array(await orig.arrayBuffer())):[],placed:localStorage.getItem('atelier.boards.v1')?.includes(id),page:location.origin,node:typeof window.require};},'u-desktop-'+fixture);
assert.equal(row.body,note);assert.equal(sha(Buffer.from(row.original)),sha(bytes));assert.equal(row.placed,true);assert.equal(row.node,'undefined');console.log(JSON.stringify({round,sha:sha(Buffer.from(row.original)),placed:row.placed,page:row.page}));
if(round===1){
await w.getByRole('button',{name:'Search references (⌘K)'}).click();
await w.getByRole('combobox',{name:'Search references'}).fill(note);
await w.getByRole('option').filter({hasText:'Screenshot'}).first().waitFor({timeout:10000});
console.log(JSON.stringify({retrievedByThought:true}));
}
}finally{await app.close();}
}
})().catch(err=>{console.error(err);process.exitCode=1});
