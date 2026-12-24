// Whole-app footprint while the smoke test indexes and searches in the real bundled app: the app,
// the WebKit processes that appeared with it, and the search worker.
//   node desktop/bench/app-footprint.mjs out.json "path/to/Atelier Pilot.app"
// Needs what smoke.cjs needs. It creates and removes a throwaway account.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const [out, appPath] = process.argv.slice(2);
const app = path.resolve(appPath);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-ps-'));
fs.writeFileSync(path.join(tmp, 'ps.swift'), String.raw`
import Foundation
@_silgen_name("proc_pid_rusage") func rusage(_ pid: Int32, _ flavor: Int32, _ buf: UnsafeMutableRawPointer) -> Int32
while true {
  var b = [pid_t](repeating: 0, count: 8192)
  let n = proc_listallpids(&b, Int32(b.count * 4))
  var rows: [String] = []
  for p in b.prefix(Int(max(n, 0))) where p > 0 {
    var path = [CChar](repeating: 0, count: 4096)
    if proc_pidpath(p, &path, 4096) <= 0 { continue }
    let s = String(cString: path)
    if !(s.contains("WebKit") || s.contains("Atelier Pilot.app")) { continue }
    var u = [UInt64](repeating: 0, count: 64)
    if rusage(p, 4, &u) != 0 { continue }
    // rusage_info_v4: phys_footprint and lifetime_max_phys_footprint.
    rows.append("{\"pid\":\(p),\"mem\":\(u[9]),\"peak\":\(u[30]),\"path\":\"\(s)\"}")
  }
  print("[" + rows.joined(separator: ",") + "]"); fflush(stdout)
  usleep(100000)
}
`);
execFileSync('swiftc', ['-O', path.join(tmp, 'ps.swift'), '-o', path.join(tmp, 'ps')], { stdio: 'inherit' });

const sampler = spawn(path.join(tmp, 'ps'), { stdio: ['ignore', 'pipe', 'inherit'] });
let before; // WebKit processes that belong to something else.
const samples = [], commands = new Map();
const role = p => {
  if (p.path.includes('WebKit')) return before.has(p.pid) ? null : path.basename(p.path);
  if (!p.path.startsWith(app)) return null;
  if (path.basename(p.path) === 'node') return 'worker';
  if (!commands.has(p.pid)) commands.set(p.pid, spawnSync('/bin/ps', ['-o', 'command=', '-p', String(p.pid)], { encoding: 'utf8' }).stdout);
  return commands.get(p.pid).includes('--inference-worker') ? 'worker' : 'app';
};
let started;
const ready = new Promise(resolve => { started = resolve; });
readline.createInterface({ input: sampler.stdout }).on('line', line => {
  const rows = JSON.parse(line);
  if (!before) { before = new Set(rows.map(p => p.pid)); started(); return; }
  const ours = rows.map(p => ({ ...p, role: role(p) })).filter(p => p.role);
  if (ours.some(p => p.role === 'app')) samples.push(ours);
});
await ready;

const load = os.loadavg().map(n => +n.toFixed(2));
const smoke = spawn(process.execPath, [path.join(here, '../src-tauri/smoke.cjs')], { env: { ...process.env, ATELIER_APP: app }, stdio: 'inherit' });
const code = await new Promise(resolve => smoke.on('exit', resolve));
sampler.kill();
fs.rmSync(tmp, { recursive: true, force: true });

const mb = b => Math.round(b / 1048576 * 10) / 10;
const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;
const sum = (rows, keep) => rows.filter(keep).reduce((n, p) => n + p.mem, 0);
const withWorker = samples.filter(s => s.some(p => p.role === 'worker'));
const without = samples.filter(s => !s.some(p => p.role === 'worker'));
const result = {
  measuredAt: new Date().toISOString(), smokeExit: code, loadBefore: load, loadAfter: os.loadavg().map(n => +n.toFixed(2)), samples: samples.length,
  units: 'MB',
  wholeAppPeak: mb(Math.max(...samples.map(s => sum(s, () => true)))),
  wholeAppMedianWhileWorkerRuns: mb(median(withWorker.map(s => sum(s, () => true)))),
  appAndWebKitMedian: mb(median(samples.map(s => sum(s, p => p.role !== 'worker')))),
  wholeAppMedianWithoutWorker: mb(median(without.map(s => sum(s, () => true)))),
  workerPeak: mb(Math.max(0, ...samples.flat().filter(p => p.role === 'worker').map(p => p.peak))),
  workerMedian: mb(median(withWorker.map(s => sum(s, p => p.role === 'worker')))),
  medianByRole: Object.fromEntries([...new Set(samples.flat().map(p => p.role))].map(r => [r, mb(median(samples.filter(s => s.some(p => p.role === r)).map(s => sum(s, p => p.role === r))))])),
};
fs.writeFileSync(out, JSON.stringify(result, null, 1) + '\n');
console.log(JSON.stringify(result));
process.exitCode = code;
