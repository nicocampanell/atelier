'use strict';
const {openIndex} = require('./index-store.cjs');
let model;
const run = openIndex(process.argv[2], async input => {
  const {createEmbedder} = await import('./ai/index.mjs');
  model ??= await createEmbedder({offline:true});
  const vector = await model.embed(input);
  if (vector.length !== 768 || !vector.every(Number.isFinite)) throw new Error('Invalid embedding');
  return vector;
});
let tail = Promise.resolve();
process.parentPort.on('message', ({data:{id,input}}) => {
  tail = tail.then(async () => {
    try {
      if (input.op === 'prepare') {
        const {ensureModel} = await import('./ai/ensure.mjs');
        await ensureModel();
        if (model) await model.dispose();
        model = undefined;
        process.parentPort.postMessage({id,result:[]});
      } else process.parentPort.postMessage({id,result:await run(input)});
    }
    catch (err) {
      console.warn('Local indexing unavailable',err.code || err.name);
      process.parentPort.postMessage({id,error:true});
    }
  });
});
