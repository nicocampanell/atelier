'use strict';
const { MAX_CAPTURE_BYTES } = require('./capture.cjs');

// Figma's desktop endpoint can render the current selection without an API token.
const endpoint = 'http://127.0.0.1:3845/mcp';
const maxResponse = Math.ceil(MAX_CAPTURE_BYTES / 3) * 4 + 65536;

async function message(response) {
  if (!response.ok) throw new Error('Figma MCP request failed');
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > maxResponse) throw Object.assign(new Error('Figma image is too large'), {code:'CAPTURE_TOO_LARGE'});
    chunks.push(chunk);
  }
  const body = Buffer.concat(chunks).toString('utf8');
  if (!response.headers.get('content-type')?.includes('text/event-stream')) return JSON.parse(body);
  for (const event of body.split(/\r?\n\r?\n/)) {
    const data = event.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart());
    if (data.length) {
      const payload = JSON.parse(data.join('\n'));
      if (payload.id !== undefined) return payload;
    }
  }
  throw new Error('Missing Figma response');
}

exports.captureFigma = async function captureFigma(request = fetch) {
  const headers = {'Content-Type':'application/json', Accept:'application/json, text/event-stream'};
  const signal = AbortSignal.timeout(8000);
  const send = (method, params, id) => request(endpoint, {
    method:'POST', headers, signal, redirect:'error',
    body:JSON.stringify({jsonrpc:'2.0',method,params,id})
  });
  const init = await send('initialize', {
    protocolVersion:'2025-03-26', capabilities:{}, clientInfo:{name:'Atelier',version:'0.1.0'}
  }, 1);
  const session = init.headers.get('mcp-session-id');
  if (session) headers['Mcp-Session-Id'] = session;
  try {
    const {result} = await message(init);
    if (!result?.protocolVersion) throw new Error('Figma MCP initialization failed');
    headers['MCP-Protocol-Version'] = result.protocolVersion;
    const ready = await send('notifications/initialized');
    if (!ready.ok) throw new Error('Figma MCP initialization failed');
    await ready.body?.cancel();
    const response = await message(await send('tools/call', {
      name:'get_screenshot', arguments:{contentsOnly:true}
    }, 2));
    const image = response.result?.content?.find(item => item.type === 'image' && item.mimeType === 'image/png');
    if (response.error || response.result?.isError || typeof image?.data !== 'string') {
      throw Object.assign(new Error('No Figma frame image'), {code:'FIGMA_NO_IMAGE'});
    }
    const bytes = Buffer.from(image.data, 'base64');
    if (bytes.length > MAX_CAPTURE_BYTES) throw Object.assign(new Error('Figma image is too large'), {code:'CAPTURE_TOO_LARGE'});
    return bytes;
  } finally {
    if (session) void request(endpoint, {
      method:'DELETE', headers, redirect:'error', signal:AbortSignal.timeout(1000)
    }).then(response => response.body?.cancel()).catch(() => {});
  }
};
