// Run from a checkout with Playwright available, after npm run package.
// Only synthetic fixtures enter the private test profile. Never opens the OS picker.
const { _electron } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const executablePath = path.join(process.env.ATELIER_OUT_DIR || path.join(__dirname,'out'),'Atelier-darwin-arm64/Atelier.app/Contents/MacOS/Atelier');
const profile = fs.mkdtempSync(path.join(os.tmpdir(),'atelier-pilot-'));
const id = crypto.randomUUID();
const folder = path.join(profile,'pending-captures');
const staged = path.join(folder,id+'.png');
const refId = 'u-desktop-'+id;

async function launch(round, png, selections = []) {
  const electron = await _electron.launch({ executablePath, args:['--user-data-dir='+profile,'--no-capture-monitor'],timeout:30000 });
  try {
    const actual = await electron.evaluate(({app}) => [app.isPackaged,app.getPath('userData')]);
    assert.equal(actual[0],true);
    assert.equal(fs.realpathSync(actual[1]),fs.realpathSync(profile));
    console.log('Packaged isolated launch', round);
    await electron.firstWindow();
    const w = electron.windows().find(win=>win.url().startsWith('atelier:')) || electron.windows()[0];
    w.on('pageerror', err => console.error(err));
    w.setDefaultTimeout(20000);
    if (round === 1) {
      const overlay = electron.windows().find(page=>page!==w) || await electron.waitForEvent('window',{timeout:15000});
      await overlay.locator('#thought').fill('Wednesday cyan layout');
      await overlay.screenshot({path:path.join(profile,'thought.png'),animations:'disabled'});
      const closed = overlay.waitForEvent('close',{timeout:10000});
      await overlay.locator('#save').click({force:true});
      await closed;
    }
    await w.getByText('Library',{exact:true}).first().waitFor();
    await w.waitForFunction(id=>localStorage.getItem('atelier.boards.v1')?.includes(id),refId);
    const state = await w.evaluate(async id=>{
      const read = req=>new Promise((ok,fail)=>{req.onsuccess=()=>ok(req.result);req.onerror=()=>fail(req.error)});
      const db = await read(indexedDB.open('atelier'));
      const ref = await read(db.transaction('refs').objectStore('refs').get(id));
      const blob = await read(db.transaction('blobs').objectStore('blobs').get(id+':orig'));
      const hash = await crypto.subtle.digest('SHA-256',await blob.arrayBuffer());
      db.close();
      return [ref.thought,Array.from(new Uint8Array(hash)),typeof window.require];
    },refId);
    assert.deepEqual(state,['Wednesday cyan layout',Array.from(crypto.createHash('sha256').update(png).digest()),'undefined']);
    assert.equal(fs.existsSync(staged),false);
    console.log('Verified capture acknowledgement, original hash, placement, note and sandbox',round);
    for (const entry of selections) {
      const key = 'u-desktop-'+entry.id;
      await w.waitForFunction(id=>localStorage.getItem('atelier.boards.v1')?.includes(id),key);
      const saved = await w.evaluate(async id=>{
        const read = req=>new Promise((ok,fail)=>{req.onsuccess=()=>ok(req.result);req.onerror=()=>fail(req.error)});
        const db = await read(indexedDB.open('atelier'));
        const ref = await read(db.transaction('refs').objectStore('refs').get(id));
        db.close();
        return [ref.kind,ref.source,ref.url,ref.body];
      },key);
      assert.deepEqual(saved,[entry.kind,entry.source,entry.url,entry.kind==='note'?entry.text:undefined]);
      assert.equal(fs.existsSync(path.join(folder,entry.id+'.json')),false);
      if(entry.url?.startsWith('file:')) assert.equal(fs.readFileSync(path.join(profile,'capture-sources',entry.id),'utf8'),entry.url);
    }
    if (selections.length) console.log('Verified synthetic selected message, design link and local file',round);
    if (round === 2) {
      await assert.rejects(w.evaluate(()=>window.atelierDesktop.embed({op:'prepare'})));
      await assert.rejects(w.evaluate(()=>window.atelierDesktop.embed({op:'index',id:'../bad'})));
      // No literal word in the title, note, source or tags matches this query.
      await w.waitForFunction(async id=>(await window.atelierDesktop.embed({op:'search',query:'blue square'})).includes(id),refId,{polling:1800,timeout:120000});
      console.log('Verified visual retrieval and invalid request rejection');
      await w.keyboard.press('Meta+k');
      const search = w.locator('input:visible').first();
      await search.fill('Wednesday');
      await w.getByText('Screenshot',{exact:true}).first().waitFor();
      console.log('Search input accepted human note query');
    }
  } finally { await electron.close(); }
}
(async()=>{
  console.log('profile',profile);
  fs.mkdirSync(folder);
  const png = await require('./ai/node_modules/sharp')({create:{width:480,height:360,channels:3,background:'#1462df'}}).png().toBuffer();
  fs.writeFileSync(staged,png);
  await launch(1,png);
  const store = require('./selection.cjs').selectionStore(folder);
  const file = path.join(profile,'Sample.fig');
  fs.writeFileSync(file,'synthetic design');
  const items = [
    await store.save({kind:'text',value:'Preserve this decision',source:'Slack',url:'https://example.org/thread'}),
    await store.save({kind:'url',value:'https://www.figma.com/design/example',source:'Figma'}),
    await store.save({kind:'file',value:file,source:'Finder'}),
  ];
  await launch(2,png,items);
  await launch(3,png,items);
  console.log('PASS');
})().catch(e=>{console.error(e);process.exitCode=1});
