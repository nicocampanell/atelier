// Tauri pilot vs Electron idle/launch benchmark.  node desktop/bench/bench.mjs [runs]
// Never launches the installed app or the release bundle in place: both are copied to a temp dir
// under benchmark-only bundle ids, so neither can reach a real library or data store.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const home = os.homedir();
const RUNS = Number(process.argv[2] || 5);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const sh = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8' }).trim();
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-bench-')));

const originals = {
  electron: '/Applications/Atelier.app',
  tauri: path.join(here, '../src-tauri/target/release/bundle/macos/Atelier Pilot.app'),
};
const ids = { electron: 'com.atelier.bench.electron', tauri: 'com.atelier.bench.tauri' };
const names = { electron: 'AtelierBench', tauri: 'atelier-bench-tauri' };

const SWIFT = String.raw`
import Cocoa
@_silgen_name("proc_pid_rusage") func rusage(_ pid: Int32, _ flavor: Int32, _ buf: UnsafeMutableRawPointer) -> Int32
typealias Resp = @convention(c) (pid_t) -> pid_t
let responsible = unsafeBitCast(dlsym(UnsafeMutableRawPointer(bitPattern: -2), "responsibility_get_pid_responsible_for_pid"), to: Resp.self)
var tb = mach_timebase_info_data_t(); mach_timebase_info(&tb)
func allPids() -> [pid_t] {
  var b = [pid_t](repeating: 0, count: 8192)
  let n = proc_listallpids(&b, Int32(b.count * 4)); return Array(b.prefix(Int(max(n, 0)))).filter { $0 > 0 }
}
func ppid(_ p: pid_t) -> pid_t {
  var i = proc_bsdinfo(); let s = Int32(MemoryLayout<proc_bsdinfo>.size)
  return proc_pidinfo(p, PROC_PIDTBSDINFO, 0, &i, s) == s ? pid_t(i.pbi_ppid) : 0
}
func exe(_ p: pid_t) -> String {
  var b = [CChar](repeating: 0, count: 4096); return proc_pidpath(p, &b, 4096) > 0 ? String(cString: b) : ""
}
func group(_ root: pid_t) -> [pid_t] {
  let all = allPids(); var set: Set<pid_t> = [root]
  for p in all where responsible(p) == root { set.insert(p) }
  var grew = true
  while grew { grew = false; for p in all where !set.contains(p) && set.contains(ppid(p)) { set.insert(p); grew = true } }
  return set.sorted()
}
// rusage_info_v4: 16-byte uuid, then u64 fields. user=0, system=1, phys_footprint=7.
func usage(_ p: pid_t) -> (cpu: Double, mem: UInt64)? {
  var b = [UInt64](repeating: 0, count: 64)
  if rusage(p, 4, &b) != 0 { return nil }
  return (Double(b[2] + b[3]) * Double(tb.numer) / Double(tb.denom) / 1e9, b[9])
}
func out(_ o: Any) { print(String(data: try! JSONSerialization.data(withJSONObject: o), encoding: .utf8)!) }
func now() -> Double { Double(DispatchTime.now().uptimeNanoseconds) / 1e9 }
func pump(_ s: Double) { RunLoop.current.run(until: Date(timeIntervalSinceNow: s)) }
let a = CommandLine.arguments
if a[1] == "win" {
  let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []
  // Front-to-back order: how much of the app's window is hidden behind other normal windows (5x5 point samples).
  let normal = list.filter { ($0[kCGWindowLayer as String] as? Int) == 0 }.map { (pid: $0[kCGWindowOwnerPID as String] as! pid_t, rect: CGRect(dictionaryRepresentation: $0[kCGWindowBounds as String] as! CFDictionary)!) }
  var visible = 0.0
  if let i = normal.firstIndex(where: { $0.pid == pid_t(a[2])! && $0.rect.width >= 600 }) {
    let r = normal[i].rect
    for x in 0..<5 { for y in 0..<5 {
      let p = CGPoint(x: r.minX + r.width * (Double(x) + 0.5) / 5, y: r.minY + r.height * (Double(y) + 0.5) / 5)
      if !normal[..<i].contains(where: { $0.rect.contains(p) }) { visible += 0.04 }
    } }
  }
  out(["visibleFraction": (visible * 100).rounded() / 100, "frontmost": NSWorkspace.shared.frontmostApplication?.localizedName ?? "?"])
} else if a[1] == "ps" {
  out(group(pid_t(a[2])!).compactMap { p -> [String: Any]? in
    let path = exe(p); if path.isEmpty { return nil }
    let u = usage(p)
    return ["pid": p, "ppid": ppid(p), "responsible": responsible(p), "path": path, "cpu": u?.cpu ?? -1, "mem": u?.mem ?? 0]
  })
} else if a[1] == "launch" {
  let cfg = NSWorkspace.OpenConfiguration()
  cfg.activates = false; cfg.createsNewApplicationInstance = true; cfg.addsToRecentItems = false
  cfg.arguments = Array(a.dropFirst(3))
  let before = NSWorkspace.shared.frontmostApplication
  var app: NSRunningApplication?; var failed: String?
  let t0 = now()
  NSWorkspace.shared.openApplication(at: URL(fileURLWithPath: a[2]), configuration: cfg) { r, e in
    DispatchQueue.main.async { app = r; failed = e?.localizedDescription }
  }
  while app == nil && failed == nil && now() - t0 < 30 { pump(0.005) }
  guard let running = app else { out(["error": failed ?? "timeout"]); exit(1) }
  let pid = running.processIdentifier
  var window: Double?; var onscreen: Double?; var size = ""
  while now() - t0 < 30 && onscreen == nil && (window == nil || now() - t0 < window! + 10) {
    let list = CGWindowListCopyWindowInfo([.optionAll], kCGNullWindowID) as? [[String: Any]] ?? []
    for w in list where (w[kCGWindowOwnerPID as String] as? pid_t) == pid && (w[kCGWindowLayer as String] as? Int) == 0 {
      let b = w[kCGWindowBounds as String] as! [String: Double]
      if b["Width"]! < 600 || b["Height"]! < 400 { continue }
      let visible = (w[kCGWindowIsOnscreen as String] as? Bool) ?? false
      // Electron creates its window hidden; only an ordered-in window counts.
      if visible { window = window ?? (now() - t0); onscreen = now() - t0; size = "\(Int(b["Width"]!))x\(Int(b["Height"]!))" }
    }
    pump(0.015)
  }
  // Settle: start of the first 1s span in which the whole process group used under 0.05 CPU-seconds.
  var samples: [(Double, Double)] = []; var settle: Double?
  while onscreen != nil && now() - t0 < 45 && settle == nil {
    let cpu = group(pid).reduce(0.0) { $0 + (usage($1)?.cpu ?? 0) }
    let t = now() - t0; samples.append((t, cpu))
    if let s = samples.last(where: { $0.0 <= t - 1.0 }), s.0 >= onscreen!, cpu - s.1 < 0.05 { settle = s.0 }
    pump(0.1)
  }
  let tookFocus = NSWorkspace.shared.frontmostApplication?.processIdentifier == pid
  if tookFocus { before?.activate() }
  out(["pid": pid, "launchedAgo": now() - t0, "windowS": onscreen as Any? ?? NSNull(), "settleS": settle as Any? ?? NSNull(), "size": size, "tookFocus": tookFocus])
}
`;
fs.writeFileSync(path.join(tmp, 'probe.swift'), SWIFT);
const probe = path.join(tmp, 'probe');
execFileSync('swiftc', ['-O', path.join(tmp, 'probe.swift'), '-o', probe], { stdio: 'inherit' });
const procs = pid => JSON.parse(sh(probe, ['ps', String(pid)]));

// Metadata only (names, sizes, mtimes) of the directories that must not change. Contents are never read.
const guarded = ['Library/Application Support/Atelier', 'Library/Application Support/com.atelier.mac.cloudpilot', 'Library/WebKit/com.atelier.mac.cloudpilot'];
function snapshot(rel) {
  const seen = new Map();
  const walk = p => {
    let s; try { s = fs.lstatSync(p); } catch { return; }
    seen.set(p, `${s.size}:${s.mtimeMs}`);
    if (s.isDirectory()) for (const n of fs.readdirSync(p)) walk(path.join(p, n));
  };
  walk(path.join(home, rel));
  return seen;
}
const diff = (a, b) => [...new Set([...a.keys(), ...b.keys()])].filter(k => a.get(k) !== b.get(k)).length;

const leftovers = kind => [
  `Library/WebKit/${ids[kind]}`, `Library/Caches/${ids[kind]}`, `Library/Caches/${names[kind]}`,
  `Library/HTTPStorages/${ids[kind]}`, `Library/HTTPStorages/${ids[kind]}.binarycookies`,
  `Library/Saved Application State/${ids[kind]}.savedState`, `Library/Preferences/${ids[kind]}.plist`,
  `Library/Application Support/${ids[kind]}`, `Library/Application Support/${names[kind]}`, `Library/Logs/${names[kind]}`,
].map(p => path.join(home, p));
const wipe = kind => leftovers(kind).forEach(p => fs.rmSync(p, { recursive: true, force: true }));

const plist = (app, key, value) => execFileSync('/usr/bin/plutil', ['-replace', key, '-string', value, path.join(app, 'Contents/Info.plist')]);
function prepare(kind) {
  const app = path.join(tmp, kind, path.basename(originals[kind]));
  fs.mkdirSync(path.dirname(app));
  execFileSync('/bin/cp', ['-Rc', originals[kind], app]);
  plist(app, 'CFBundleIdentifier', ids[kind]);
  if (kind === 'electron') {
    const dir = path.join(app, 'Contents/Resources/app');
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json')));
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ ...pkg, name: 'atelier-bench', productName: names.electron }));
    // Hard userData override ahead of all app code, on top of --user-data-dir.
    const guard = `{const {app}=require('electron');const fs=require('node:fs');
const want=process.argv.find(a=>a.startsWith('--bench-profile='))?.slice(16);
if(!want){app.exit(9);process.exit(9);}
const before=app.getPath('userData');app.setPath('userData',want);
fs.writeFileSync(want+'/bench-userdata.json',JSON.stringify({name:app.getName(),switchOnly:before,effective:app.getPath('userData')}));}\n`;
    const main = path.join(dir, 'main.cjs');
    const source = fs.readFileSync(main, 'utf8');
    fs.writeFileSync(main, guard + source);
  }
  execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', app], { stdio: 'ignore' });
  return app;
}

async function stop(pid) {
  const tracked = procs(pid);
  const alive = () => tracked.filter(p => {
    try { process.kill(p.pid, 0); } catch { return false; }
    return spawnSync('/bin/ps', ['-p', String(p.pid), '-o', 'comm='], { encoding: 'utf8' }).stdout.trim() === p.path;
  });
  try { process.kill(pid, 'SIGTERM'); } catch {}
  for (let i = 0; i < 50 && alive().length; i++) await sleep(100);
  for (const p of alive()) { try { process.kill(p.pid, 'SIGKILL'); } catch {} }
  await sleep(1000);
  return alive().map(p => p.pid);
}

const label = p => p.path.includes('WebKit') ? path.basename(p.path) : p.path.includes('.app/') ? path.basename(p.path) : p.path;
function footprintTool(pid) {
  const r = spawnSync('/usr/bin/footprint', ['-f', 'bytes', '-p', String(pid)], { encoding: 'utf8' });
  const m = r.stdout?.match(/Footprint:\s+(\d+)\s*B/);
  return m ? Number(m[1]) : null;
}

const mb = b => Math.round(b / 1048576 * 10) / 10;
let current;
async function run(kind, app, index, warmup) {
  wipe(kind);
  const profile = path.join(tmp, `profile-${kind}-${index}`);
  fs.mkdirSync(profile);
  const args = kind === 'electron'
    ? [`--user-data-dir=${profile}`, `--bench-profile=${profile}`, '--no-capture-monitor', '--use-mock-keychain']
    : [];
  const load = os.loadavg().map(n => +n.toFixed(2));
  const launched = JSON.parse(sh(probe, ['launch', app, ...args]));
  if (launched.error) throw new Error(`${kind}: ${launched.error}`);
  current = launched.pid;
  const at = Date.now() - launched.launchedAgo * 1000;
  let userData;
  if (kind === 'electron') {
    userData = JSON.parse(fs.readFileSync(path.join(profile, 'bench-userdata.json')));
    if (userData.effective !== profile) throw new Error('userData not isolated');
  }
  let result;
  if (!warmup) {
    await sleep(Math.max(0, at + 60000 - Date.now()));
    const a = procs(launched.pid);
    const windowAt60 = JSON.parse(sh(probe, ['win', String(launched.pid)]));
    const processes = a.map(p => ({ pid: p.pid, ppid: p.ppid, responsiblePid: p.responsible, name: label(p), footprintMB: mb(p.mem), footprintToolMB: (v => v === null ? null : mb(v))(footprintTool(p.pid)) }));
    const start = procs(launched.pid), t1 = performance.now();
    await sleep(30000);
    const end = procs(launched.pid), seconds = (performance.now() - t1) / 1000;
    const windowAt90 = JSON.parse(sh(probe, ['win', String(launched.pid)]));
    for (const p of processes) {
      const s = start.find(q => q.pid === p.pid), e = end.find(q => q.pid === p.pid);
      p.cpuPercent = s && e ? +((e.cpu - s.cpu) / seconds * 100).toFixed(3) : null;
    }
    const cpu = end.reduce((sum, p) => sum + Math.max(0, p.cpu - (start.find(q => q.pid === p.pid)?.cpu ?? 0)), 0);
    result = {
      name: `${kind}-${index}`,
      metrics: {
        windowS: launched.windowS && +launched.windowS.toFixed(3), settleS: launched.settleS && +launched.settleS.toFixed(3),
        idleFootprintMB: +processes.reduce((s, p) => s + p.footprintMB, 0).toFixed(1),
        idleFootprintToolMB: processes.every(p => p.footprintToolMB !== null) ? +processes.reduce((s, p) => s + p.footprintToolMB, 0).toFixed(1) : null,
        processCount: processes.length, idleCpuPercent: +(cpu / seconds * 100).toFixed(3),
      },
      context: { app: kind, loadAtLaunch: load, loadAfter: os.loadavg().map(n => +n.toFixed(2)), windowSize: launched.size, tookFocus: launched.tookFocus, userData, windowAt60, windowAt90, processes, startedAt: new Date(at).toISOString() },
    };
  }
  const left = await stop(launched.pid);
  current = undefined;
  if (result) result.context.leftoverPids = left;
  if (left.length) throw new Error(`processes left behind: ${left}`);
  wipe(kind);
  fs.rmSync(profile, { recursive: true, force: true });
  return result;
}

const before = guarded.map(snapshot);
const results = [];
const apps = {};
try {
  spawnSync('/bin/sh', ['-c', `caffeinate -i -w ${process.pid} >/dev/null 2>&1 &`]);
  for (const kind of ['tauri', 'electron']) apps[kind] = prepare(kind);
  for (const kind of ['tauri', 'electron']) await run(kind, apps[kind], 'warmup', true);
  console.log('warmups done; guarded dirs changed:', guarded.map((g, i) => diff(before[i], snapshot(g))));
  for (let i = 1; i <= RUNS; i++) for (const kind of ['tauri', 'electron']) {
    const r = await run(kind, apps[kind], i, false);
    results.push(r);
    console.log(r.name, JSON.stringify(r.metrics), 'load', r.context.loadAtLaunch.join(' '));
    fs.writeFileSync(path.join(here, 'results.json'), JSON.stringify(results, null, 2));
  }
  const size = p => Number(sh('/usr/bin/du', ['-sk', p]).split('\t')[0]) / 1024;
  const cache = path.join(home, 'Library/Caches/Atelier/embeddinggemma-2');
  for (const kind of ['tauri', 'electron']) results.push({ name: `${kind}-size`, metrics: { installedMB: +size(originals[kind]).toFixed(1), du: sh('/usr/bin/du', ['-sh', originals[kind]]).split('\t')[0] }, context: { path: originals[kind] } });
  results.push({ name: 'model-cache', metrics: { sizeMB: fs.existsSync(cache) ? +size(cache).toFixed(1) : null }, context: { note: 'shared by both apps, excluded from installed size', path: cache } });
  results.push({ name: 'isolation-check', metrics: { changedEntries: Object.fromEntries(guarded.map((g, i) => [g, diff(before[i], snapshot(g))])) }, context: { entries: Object.fromEntries(guarded.map((g, i) => [g, before[i].size])), method: 'lstat size+mtime before and after all runs' } });
  fs.writeFileSync(path.join(here, 'results.json'), JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results.slice(-4).map(r => [r.name, r.metrics])));
} finally {
  if (current) console.log('left after abort:', await stop(current));
  for (const kind of ['tauri', 'electron']) wipe(kind);
  const lsregister = '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';
  for (const app of Object.values(apps)) spawnSync(lsregister, ['-u', app]);
  fs.rmSync(tmp, { recursive: true, force: true });
}
