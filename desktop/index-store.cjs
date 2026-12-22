'use strict';
const { DatabaseSync } = require('node:sqlite');
const { createHash } = require('node:crypto');
const version = 'eg2-daa72c51-q4-768-v1';

function fuse(lists) {
  const scores = new Map();
  for (const list of lists) {
    let rank = 1;
    for (const id of new Set(list)) {
      scores.set(id, (scores.get(id) || 0) + 1 / (60 + rank++));
    }
  }
  return [...scores.keys()].sort((a,b) => scores.get(b)-scores.get(a) || a.localeCompare(b));
}

function openIndex(file, encode) {
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE IF NOT EXISTS refs(id TEXT PRIMARY KEY,kind TEXT,body TEXT);
    CREATE VIRTUAL TABLE IF NOT EXISTS words USING fts5(id UNINDEXED,body);
    CREATE TABLE IF NOT EXISTS vectors(id TEXT REFERENCES refs(id) ON DELETE CASCADE,
      channel TEXT,hash TEXT,data BLOB,PRIMARY KEY(id,channel));`);
  async function index(input) {
    const {id,kind,text,bytes,video} = input;
    db.prepare('INSERT INTO refs VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body, kind=excluded.kind').run(id,kind,text);
    db.prepare('DELETE FROM words WHERE id=?').run(id);
    db.prepare('INSERT INTO words VALUES(?,?)').run(id,text);
    const sources = [['text', {kind:'text',text,task:'document'}, [text]]];
    if (bytes) sources.push(['media', {kind:'image',bytes}, [bytes]]);
    if (video) {
      const {frames,duration,samples} = video;
      sources.push(['media',{kind:'video',frames,duration},[String(duration),...frames.flatMap(f=>[String(f.timestamp),f.bytes])]]);
      if (samples?.length) sources.push(['audio',{kind:'audio',samples,sampleRate:16000},[samples]]);
      else db.prepare("DELETE FROM vectors WHERE id=? AND channel='audio'").run(id);
    }
    for (const [channel,payload,parts] of sources) {
      const digest = createHash('sha256').update(version);
      for (const part of parts) digest.update(part);
      const hash = digest.digest('hex');
      if (db.prepare('SELECT hash FROM vectors WHERE id=? AND channel=?').get(id,channel)?.hash === hash) continue;
      db.prepare('DELETE FROM vectors WHERE id=? AND channel=?').run(id,channel);
      const vector = await encode(payload);
      db.prepare('INSERT INTO vectors VALUES(?,?,?,?)').run(id,channel,hash,Buffer.from(Float32Array.from(vector).buffer));
    }
    return [];
  }
  async function search({query,kind}) {
    const words = query.match(/[\p{L}\p{N}]+/gu)?.slice(0,24);
    const literal = words ? db.prepare('SELECT words.id FROM words JOIN refs ON refs.id=words.id WHERE words MATCH ? AND (? IS NULL OR kind=?) ORDER BY rank LIMIT 80')
      .all(words.map(w => '"'+w+'"*').join(' AND '),kind??null,kind??null).map(r=>r.id) : [];
    if (!db.prepare('SELECT 1 FROM vectors LIMIT 1').get()) return literal;
    let q;
    try { q = await encode({kind:'text',task:'query',text:query}); } catch { return literal; }
    const channels = {text:[], media:[], audio:[]};
    for (const row of db.prepare('SELECT id,channel,data FROM vectors JOIN refs USING(id) WHERE ? IS NULL OR kind=?').iterate(kind??null,kind??null)) {
      const v = new Float32Array(row.data.buffer,row.data.byteOffset,row.data.byteLength/4);
      let score = 0;
      for (let i=0;i<q.length;i++) score += q[i]*v[i];
      if (score >= 0.2) channels[row.channel].push({id:row.id,score});
    }
    return fuse([literal,...Object.values(channels).map(rows => rows.sort((a,b)=>b.score-a.score).slice(0,30).map(r=>r.id))]);
  }
  return async input => {
    if (input.op === 'index') return index(input);
    if (input.op === 'search') return search(input);
    const ids = new Set(input.ids);
    for (const {id} of db.prepare('SELECT id FROM refs').all()) {
      if (ids.has(id)) continue;
      db.prepare('DELETE FROM words WHERE id=?').run(id);
      db.prepare('DELETE FROM refs WHERE id=?').run(id);
    }
    return [];
  };
}
module.exports = { openIndex, fuse };
