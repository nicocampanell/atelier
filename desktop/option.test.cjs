'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');

function setup() {
  const listeners = new Map(), sent = [];
  const electron = {
    contextBridge:{exposeInMainWorld(){}},
    ipcRenderer:{on(){},send:channel=>sent.push(channel)},
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('./preload.cjs'),'utf8'), {
    require:()=>electron,
    window:{addEventListener:(type,fn)=>listeners.set(type,fn)},
  });
  function fire(type, props={}) {
    listeners.get(type)({isTrusted:true,timeStamp:0,key:'Alt',code:'AltLeft',altKey:type==='keydown',...props});
  }
  return {fire,sent};
}

test('a clean pair of Option taps triggers once, with either Option key', () => {
  for (const code of ['AltLeft','AltRight']) {
    const {fire,sent} = setup();
    for (let i=0;i<5;i++) {
      fire('keydown',{code});
      fire('keyup',{code,timeStamp:i*800});
      assert.equal(sent.length,i);
      fire('keydown',{code});
      fire('keyup',{code,timeStamp:i*800+550});
      assert.equal(sent.length,i+1);
    }
  }
});

test('slow, interrupted and untrusted pairs do not activate', () => {
  for (const action of ['slow','untrusted','wheel','pointerdown','blur','compositionstart','keydown']) {
    const {fire,sent} = setup();
    fire('keydown');
    fire('keyup');
    if (!['slow','untrusted'].includes(action)) fire(action,{key:'a',code:'KeyA'});
    fire('keydown');
    fire('keyup',{timeStamp:action==='slow'?551:200,isTrusted:action!=='untrusted'});
    assert.deepEqual(sent,[]);
  }
});

test('Option shortcuts, accented letters, mouse gestures and focus changes never arm capture', () => {
  for (const interrupt of ['pointerdown','wheel','blur','compositionstart','keydown']) {
    const {fire,sent} = setup();
    fire('keydown');
    fire(interrupt,{key:'e',code:'KeyE'});
    fire('keyup');
    fire('keydown'); fire('keyup');
    assert.deepEqual(sent,[]);
  }
  for (const props of [{ctrlKey:true},{shiftKey:true},{metaKey:true},{target:{type:'password'}}]) {
    const {fire,sent} = setup();
    fire('keydown'); fire('keyup');
    fire('keydown',props);
    fire('keyup');
    assert.deepEqual(sent,[]);
  }
});
