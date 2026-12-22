// Run against an isolated package. Only the selector's final coordinates are
// simulated. Rendering, crop, save acknowledgement and preview use real code.
const { _electron } = require('playwright');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

(async()=>{
  const profile = fs.mkdtempSync(path.join(os.tmpdir(),'atelier-element-'));
  const executablePath = path.join(process.env.ATELIER_OUT_DIR || path.join(__dirname,'out'),'Atelier-darwin-arm64/Atelier.app/Contents/MacOS/Atelier');
  const app = await _electron.launch({executablePath,args:['--user-data-dir='+profile,'--no-capture-monitor']});
  try {
    const w = await app.firstWindow();
    await w.getByText('Library',{exact:true}).first().waitFor();
    await w.evaluate(()=>{
      const card = document.createElement('div');
      card.dataset.block = 'fixture';
      card.style.cssText = 'position:fixed;top:140px;left:200px;width:180px;height:130px;background:#1462df;z-index:2147483647';
      document.body.appendChild(card);
    });
    await app.evaluate(async ({app,BrowserWindow})=>{
      const win = BrowserWindow.getAllWindows()[0];
      win.show(); app.focus({steal:true}); win.focus();
      const load = process.getBuiltinModule('module').createRequire(app.getAppPath()+'/main.cjs');
      const bridge = load('./native/atelier-access.node');
      if(typeof bridge.requestScreen!=='function' || typeof bridge.resolve!=='function') throw Error('Missing native bridge');
      try { await bridge.resolve(NaN,0); throw Error('Invalid point accepted'); }
      catch (err) { if (!(err instanceof TypeError)) throw err; }
      const {ChildProcess} = load('node:child_process');
      const original = ChildProcess.prototype.spawn;
      ChildProcess.prototype.spawn = function(opts){
        const result = original.call(this,opts);
        if (opts.args.includes('--select')) {
          ChildProcess.prototype.spawn = original;
          this.stdout.once('data',()=>{
            const {x,y}=win.getContentBounds();
            const message = {event:'point',rect:{x:x+255,y:y+180,width:1,height:1}};
            setImmediate(()=>{ this.stdout.push(Buffer.from(JSON.stringify(message)+'\n')); this.kill(); });
          });
        }
        return result;
      };
    });
    await w.waitForFunction(()=>document.hasFocus());
    const opened = app.waitForEvent('window',{timeout:15000});
    await w.keyboard.press('Alt');
    await w.keyboard.press('Alt');
    const preview = await opened;
    await preview.locator('#image').waitFor({state:'visible',timeout:6000});
    assert.equal(await preview.locator('#title').textContent(),'Canvas capture');
    const [width,height] = await preview.locator('#image').evaluate(img=>[img.naturalWidth,img.naturalHeight]);
    assert.ok(Math.abs(width/height - 180/130)<0.02);
    console.log('PASS: native module loaded inside Electron, synthetic canvas click saved and previewed at expected aspect ratio.');
  } finally {
    await app.close();
    fs.rmSync(profile,{recursive:true,force:true});
  }
})().catch(err=>{console.error(err);process.exitCode=1});
