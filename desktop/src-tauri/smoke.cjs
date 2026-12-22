'use strict';
// End-to-end smoke in the real Tauri window against the live project, with a throwaway account.
// Needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in ../../.env.local, and a built renderer:
//   sh run.sh smoke       (dev build)
//   sh run.sh smoke-app   (the bundled .app, started with no PATH)
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { randomUUID, randomBytes } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const root = path.resolve(__dirname, '../..');
const { createClient } = require(path.join(root, 'web/node_modules/@supabase/supabase-js'));

const readEnv = file => Object.fromEntries(fs.readFileSync(path.join(root, file), 'utf8').split('\n')
  .map(line => line.match(/^([A-Z_]+)=(.*)$/)).filter(Boolean)
  .map(([, key, value]) => [key, value.trim().replace(/^(['"])(.*)\1$/, '$2')]));
const env = readEnv('.env.local');
assert.equal(env.SUPABASE_URL, readEnv('web/.env.local').VITE_SUPABASE_URL, 'renderer and admin projects differ');
const admin = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
const bucket = admin.storage.from('atelier-assets');

// Fresh WebKit data stores per run: the first is one "Mac", the second another.
const stores = [[...randomBytes(16)], [...randomBytes(16)]];
const app = process.env.ATELIER_APP && path.resolve(process.env.ATELIER_APP);
function launch(phase, extra) {
  const smoke = { ATELIER_SMOKE: JSON.stringify({ phase, ...extra }) };
  // The bundle gets no PATH, so it cannot fall back on a Node installed on this Mac.
  const [command, args, childEnv] = app
    ? [path.join(app, 'Contents/MacOS/atelier-pilot'), [], { HOME: os.homedir(), ...smoke }]
    : ['cargo', ['run', '--locked', '-q', '--features', 'smoke'], { ...process.env, ...smoke }];
  const run = spawnSync(command, args, { cwd: app ? os.tmpdir() : __dirname, encoding: 'utf8', timeout: 900000, env: childEnv });
  const lines = run.stdout.split('\n');
  const line = lines.find(l => /^pilot-(ready|failed)/.test(l)) ?? 'no result';
  if (run.status !== 0 || !line.startsWith('pilot-ready')) throw new Error(`${phase}: ${line}\n${lines.filter(l => l.startsWith('pilot-step')).slice(-4).join('\n')}\n${run.stderr.slice(-1500)}`);
  return line.slice('pilot-ready:'.length);
}

const searchDir = uid => path.join(os.homedir(), 'Library/Application Support/com.atelier.mac.cloudpilot/search', uid);

async function cleanup(uid) {
  for (const folder of (await bucket.list(`${uid}/desktop`)).data ?? []) {
    const files = (await bucket.list(`${uid}/desktop/${folder.name}`)).data ?? [];
    if (files.length) assert.equal((await bucket.remove(files.map(f => `${uid}/desktop/${folder.name}/${f.name}`))).error, null);
  }
  assert.equal((await admin.auth.admin.deleteUser(uid)).error, null);
  fs.rmSync(searchDir(uid), { recursive: true, force: true });
  for (const store of stores) {
    const id = Buffer.from(store).toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-');
    // Unbundled builds are filed under the binary name, the .app under its identifier.
    for (const owner of ['atelier-pilot', 'com.atelier.mac.cloudpilot'])
      fs.rmSync(path.join(os.homedir(), 'Library/WebKit', owner, 'WebsiteDataStore', id), { recursive: true, force: true });
  }
  console.log('CLEANUP test account, media, local index and WebKit stores');
}

(async () => {
  // A sleeping display stops WebKit's animation frames. Ends with this process.
  spawn('/usr/bin/caffeinate', ['-d', '-i', '-w', String(process.pid)], { stdio: 'ignore' }).unref();
  const email = `atelier-smoke-${randomUUID()}@example.com`;
  const password = randomUUID() + randomUUID();
  const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  assert.equal(created.error, null);
  const uid = created.data.user.id;
  try {
    launch('seed', { store: stores[0], email, password });
    console.log('PASS signed in, created image + note, local search in Tauri');

    const row = await admin.from('desktop_library').select('snapshot').eq('user_id', uid).single();
    assert.equal(row.error, null);
    const image = row.data.snapshot.refs.find(r => r.kind === 'image');
    const note = row.data.snapshot.refs.find(r => r.kind === 'note')?.id;
    assert.ok(image && note, 'cloud row is missing the image or the note');
    const files = (await bucket.list(`${uid}/desktop/${image.id}`)).data.map(f => f.name);
    assert.ok(files.includes('orig'), 'original was not uploaded');
    console.log('PASS cloud row and uploaded media:', files.join(', '));

    launch('restore', { store: stores[0], note });
    const index = new DatabaseSync(path.join(searchDir(uid), 'index.sqlite'), { readOnly: true });
    assert.ok(index.prepare("SELECT 1 FROM vectors WHERE id=? AND channel='media'").get(image.id), 'image was not embedded');
    index.close();
    console.log('PASS image embedded by the local model');
    console.log('PASS session restored after app restart; literal and semantic search');
    launch('offline', { store: stores[0], note });
    console.log('PASS offline reopen from cache (Supabase requests blocked in the webview)');
    console.log('PASS fresh data store downloaded cloud media:', launch('device', { store: stores[1], email, password, note }));
    const neighbour = searchDir(randomUUID());
    fs.mkdirSync(neighbour);
    try {
      assert.ok(fs.existsSync(searchDir(uid)));
      launch('signout', { store: stores[0] });
      assert.ok(!fs.existsSync(searchDir(uid)), 'sign-out left the search index behind');
      assert.ok(fs.existsSync(neighbour), 'sign-out removed another account\u2019s index');
    } finally {
      fs.rmSync(neighbour, { recursive: true, force: true });
    }
    console.log('PASS sign-out deleted only this account\u2019s search index');
  } finally {
    await cleanup(uid);
  }
})().catch(error => { console.error(error.message); process.exitCode = 1; });
