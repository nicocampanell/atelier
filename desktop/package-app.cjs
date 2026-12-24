'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { packager } = require('@electron/packager');

async function main() {
  const stage = await fs.mkdtemp(path.join(os.tmpdir(), 'atelier-app-stage-'));
  try {
    for (const name of ['main.cjs', 'preload.cjs', 'capture.cjs', 'selection.cjs', 'capture-controller.cjs', 'local-capture.cjs', 'figma-capture.cjs', 'notch-window.cjs', 'notch-preload.cjs', 'notch.html', 'notch.css', 'notch.js', 'embed.cjs', 'inference.cjs', 'index-store.cjs']) {
      await fs.copyFile(path.join(__dirname, name), path.join(stage, name));
    }
    const native = path.join(__dirname, 'native');
    const binary = path.join(native, 'atelier-capture');
    const bridge = path.join(native,'atelier-access.node');
    const sources = (await fs.readdir(native)).filter(f=>/\.(swift|c|h|sh)$/.test(f));
    const newest = Math.max(...await Promise.all(sources.map(async f=>(await fs.stat(path.join(native,f))).mtimeMs)));
    for (const target of [binary,bridge]) {
      if ((await fs.stat(target).catch(()=>({mtimeMs:0}))).mtimeMs < newest) {
        require('node:child_process').execFileSync('/bin/sh', [path.join(native,'build.sh')]);
        break;
      }
    }
    await fs.mkdir(path.join(stage,'native'));
    await fs.copyFile(bridge,path.join(stage,'native','atelier-access.node'));
    await fs.copyFile(binary,path.join(stage,'native','atelier-capture'));
    await fs.access(path.join(__dirname, 'ai', 'index.mjs'));
    await fs.access(path.join(__dirname, 'ai', 'ensure.mjs'));
    await fs.access(path.join(__dirname, 'ai', 'node_modules', '@huggingface', 'transformers', 'package.json'));
    await fs.cp(path.join(__dirname, 'ai'), path.join(stage, 'ai'), { recursive: true });
    await fs.cp(path.join(__dirname, '../web/dist-desktop'), path.join(stage, 'renderer'), { recursive: true });
    await fs.writeFile(path.join(stage, 'package.json'), JSON.stringify({ name: 'atelier-desktop', productName: 'Atelier', version: '0.1.0', main: 'main.cjs', private: true }));
    const electronVersion = require('electron/package.json').version;
    const output = await packager({ dir: stage, name: 'Atelier', appBundleId: 'com.atelier.desktop', electronVersion, platform: 'darwin', arch: 'arm64', icon: path.join(__dirname, 'icon.icns'), out: process.env.ATELIER_OUT_DIR || path.join(__dirname, 'out'), overwrite: true, asar: false, prune: false, quiet: true, ...(process.env.ATELIER_ELECTRON_ZIP_DIR ? { electronZipDir: process.env.ATELIER_ELECTRON_ZIP_DIR } : {}), extendInfo: { NSScreenCaptureDescription: 'Atelier captures a selected screen region when you request it.' } });
    // Give the local macOS build its own identity instead of Electron's linker signature.
    if (process.platform === 'darwin') {
      const bundle = path.join(output[0], 'Atelier.app');
      const {execFileSync} = require('node:child_process');
      // A stable identity keeps the designated requirement (identifier + certificate) constant across rebuilds,
      // so macOS privacy grants survive. Run desktop/setup-signing.sh once. "-" opts in to ad hoc signing.
      const identity = process.env.ATELIER_SIGN_IDENTITY || 'Atelier Local Signing';
      if (identity !== '-') {
        const found = execFileSync('/usr/bin/security', ['find-identity','-p','codesigning'], {encoding:'utf8'});
        if (!found.includes(`"${identity}"`) && !found.includes(identity.toUpperCase())) {
          throw new Error(`Signing identity "${identity}" not found. Run desktop/setup-signing.sh, or set ATELIER_SIGN_IDENTITY to another identity ("-" for ad hoc, which loses privacy grants on every rebuild).`);
        }
      }
      // --deep with --identifier would stamp com.atelier.desktop on every nested helper and framework, and it
      // skips loose binaries such as atelier-capture. Sign nested code inside-out with its own identifiers instead,
      // then seal the main app (without --deep) as com.atelier.desktop.
      const sign = (target, extra = []) => execFileSync('/usr/bin/codesign', ['--force', '--sign', identity, ...extra, target]);
      const frameworks = path.join(bundle, 'Contents', 'Frameworks');
      for (const entry of (await fs.readdir(frameworks)).sort()) sign(path.join(frameworks, entry), ['--deep']);
      const nativeDir = path.join(bundle, 'Contents', 'Resources', 'app', 'native');
      for (const entry of ['atelier-access.node', 'atelier-capture']) sign(path.join(nativeDir, entry));
      sign(bundle, ['--identifier', 'com.atelier.desktop']);
      execFileSync('/usr/bin/codesign', ['--verify','--deep','--strict',bundle]);
    }
    console.log(`Packaged ${output.join(', ')}`);
  } finally { await fs.rm(stage, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
