const test = require('node:test');
const assert = require('node:assert/strict');
const {openIndex, fuse} = require('./index-store.cjs');
test('fuses channels once, with a stable tie break', () => {
  assert.deepEqual(fuse([['b','b','a'],['a','b']]),['a','b']);
});
test('media and note indexing, edits, filtering and removal', async () => {
  const calls = [];
  const exec = openIndex(':memory:', async item => {
    calls.push(item.kind);
    return item.kind === 'image' || item.text === 'forest' ? [1,0] : [0,1];
  });
  const row = {op:'index',id:'u-1',kind:'image',text:'screenshot',bytes:new Uint8Array([42])};
  await exec(row);
  await exec({...row,text:'new thought'});
  assert.deepEqual(calls,['text','image','text']);
  const query = {op:'search',query:'forest'};
  assert.deepEqual(await exec(query),['u-1']);
  assert.deepEqual(await exec({...query,kind:'note'}),[]);
  await exec({op:'reconcile',ids:[]});
  assert.deepEqual(await exec(query),[]);
});
test('FTS with no model and punctuation', async () => {
  const exec = openIndex(':memory:', async () => {throw new Error('offline')});
  await assert.rejects(exec({op:'index',id:'u-2',kind:'note',text:'Monday journal'}));
  assert.deepEqual(await exec({op:'search',query:'"Mon* journal !'}),['u-2']);
});
test('removing a video soundtrack removes the previous audio match', async () => {
  const exec = openIndex(':memory:', async input => input.kind === 'audio' || input.task === 'query' ? [1,0] : [0,1]);
  const video = {frames:[{bytes:new Uint8Array([1]),timestamp:0}],duration:1};
  const row = {op:'index',id:'u-video',kind:'video',text:'waterfall',video};
  const search = {op:'search',query:'birds'};
  await exec({...row,video:{...video,samples:new Float32Array([0.25])}});
  assert.deepEqual(await exec(search),['u-video']);
  await exec(row);
  assert.deepEqual(await exec(search),[]);
});
