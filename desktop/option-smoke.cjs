// Packaged foreground fallback, without a global event tap, private selections or screenshots.
const { _electron } = require('playwright');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { setTimeout: wait } = require('node:timers/promises');

(async()=>{
  const profile = fs.mkdtempSync(path.join(os.tmpdir(),'atelier-option-'));
  const executablePath = path.join(process.env.ATELIER_OUT_DIR || path.join(__dirname,'out'),'Atelier-darwin-arm64/Atelier.app/Contents/MacOS/Atelier');
  const electron = await _electron.launch({executablePath,args:['--user-data-dir='+profile,'--no-capture-monitor','--test-cancel-selector']});
  try {
    const w = await electron.firstWindow();
    await w.getByText('Library',{exact:true}).first().waitFor();
    // Bringing a page forward does not activate the macOS application.
    await electron.evaluate(({app, BrowserWindow})=>{
      const win = BrowserWindow.getAllWindows()[0];
      win.show();
      app.focus({steal:true});
      win.focus();
    });
    for (let i=0;i<50;i++) {
      if (await electron.evaluate(({BrowserWindow})=>!!BrowserWindow.getFocusedWindow())) break;
      await wait(60);
    }
    const focused = () => electron.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].isFocused());
    assert.ok(await focused(),'Atelier needs keyboard focus to test its local shortcut');
    const pid = electron.process().pid;
    let output = '';
    electron.process().stdout.on('data', chunk=>{output += chunk.toString()});
    const selectors = () => execFileSync('ps',['-A','-o','ppid=,command='],{encoding:'utf8'})
      .split('\n').filter(line=>line.trim().startsWith(pid+' ') && line.includes('/atelier-capture --select')).length;
    assert.equal(selectors(),0);
    await w.keyboard.press('Alt+ArrowLeft');
    await wait(180);
    assert.equal(selectors(),0);
    await w.keyboard.press('Alt');
    await wait(700);
    assert.equal(selectors(),0,'A single Option tap must not launch a selector');
    const count = word=>output.split('Atelier selector '+word).length-1;
    for (let round=1;round<=5;round++) {
      for(let i=0;i<40 && !await focused();i++) await wait(50);
      assert.ok(await focused(),'Atelier did not regain keyboard focus after dismissal');
      await w.keyboard.press('Alt');
      await wait(90);
      await w.keyboard.press('Alt');
      for(let i=0;i<100 && count('visible')<round;i++) await wait(50);
      assert.equal(count('visible'),round,'Missing full-display panel after double Option');

      assert.equal(selectors(),1,'Exactly one active native selector');
      assert.ok(await focused(),'The overlay took keyboard focus');
      await w.keyboard.press('Escape');
      for(let i=0;i<60 && count('cancelled')<round;i++) await wait(50);
      assert.equal(count('visible'),round,'One visible selector per double-tap');
      assert.equal(count('cancelled'),round,'Selector failed to dismiss');
      assert.equal(selectors(),0,'Escape must close the helper');
      console.log('PASS: visible and dismissed',round);
    }
    console.log('PASS: five double-taps, no activation for single Option or Option+ArrowLeft.');
  } finally {
    await electron.close();
    fs.rmSync(profile,{recursive:true,force:true});
  }
})().catch(err=>{console.error(err);process.exitCode=1});
