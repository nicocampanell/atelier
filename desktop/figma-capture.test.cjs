'use strict';
const assert = require('node:assert/strict');
const {test} = require('node:test');
const {captureFigma} = require('./figma-capture.cjs');

function desktopServer(result, requests) {
  return async (url, options) => {
    assert.equal(url,'http://127.0.0.1:3845/mcp');
    assert.equal(options.redirect,'error');
    const request = options.body && JSON.parse(options.body);
    requests.push(request?.method ?? options.method);
    if (request?.method === 'initialize') {
      return Response.json({id:1,result:{protocolVersion:'2025-03-26'}}, {headers:{'mcp-session-id':'test'}});
    }
    assert.equal(options.headers['Mcp-Session-Id'],'test');
    if (request?.method === 'tools/call') {
      assert.deepEqual(request.params,{name:'get_screenshot',arguments:{contentsOnly:true}});
      const body = 'event: message\r\ndata: ' + JSON.stringify({id:2,result}) + '\r\n\r\n';
      return new Response(body,{headers:{'Content-Type':'text/event-stream'}});
    }
    return new Response(null,{status:202});
  };
}

test('exports the current Figma selection and closes the MCP session', async () => {
  const requests = [];
  const png = Buffer.from([137,80,78,71,13,10,26,10]);
  const server = desktopServer({content:[{type:'image',mimeType:'image/png',data:png.toString('base64')}]},requests);
  assert.deepEqual(await captureFigma(server),png);
  assert.deepEqual(requests,['initialize','notifications/initialized','tools/call','DELETE']);
});

test('reports an unavailable Figma selection and closes the MCP session', async () => {
  const requests = [];
  const server = desktopServer({isError:true,content:[{type:'text',text:'Select a node'}]},requests);
  await assert.rejects(captureFigma(server),{code:'FIGMA_NO_IMAGE'});
  assert.equal(requests.at(-1),'DELETE');
});
