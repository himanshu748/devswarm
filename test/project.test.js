import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { demoEvents } from '../ui/demo-events.js';

const app = await readFile(new URL('../ui/app.html', import.meta.url), 'utf8');
const landing = await readFile(new URL('../ui/index.html', import.meta.url), 'utf8');

// Exercise the same inline helpers as the browser, with no network or DOM.
function helper(name, context) {
  const start = app.indexOf('function ' + name + '(');
  const source = app.slice(start, app.indexOf('\n}', start) + 2);
  return runInNewContext('(' + (name === 'requestProject' ? 'async ' : '') + source + ')', context);
}

test('both entry points offer the existing no-token replay', () => {
  for (const page of [landing, app]) assert.match(page, /href="\/app\?demo=1">Try synthetic replay \(no token\)/);
});

test('the shared progress indicator follows repair and ends without synthetic app actions', () => {
  const step = helper('runStep', { demoMode:true });
  const trace = scenario => demoEvents(scenario).map(([, event]) => step(event)).filter(Boolean);
  const success = trace('success');
  assert.deepEqual(success.map(([index]) => index), [0, 0, 1, 2, 1, 2, 3]);
  assert.match(success.at(-1)[1], /No app created/);
  assert.equal(trace('failure').at(-1)[0], -1);
  assert.equal(step({ type:'stage', stage:'refining' })[0], 1);
  assert.equal(step({ type:'refined', verdict:'fail' })[0], 3);
  assert.equal(step({ type:'doctor_diagnosis' }), undefined);
});

test('project requests preserve generation and refinement payloads and preview identity', async () => {
  const calls = [];
  const result = { id:'books', preview:'/preview/books/', verdict:'pass' };
  const request = helper('requestProject', {
    fetch:async (path, options) => {
      calls.push([path, options.method, JSON.parse(options.body)]);
      return Response.json(result);
    }
  });
  assert.deepEqual(await request(null, 'Books'), result);
  assert.deepEqual(await request('books', 'Add filters'), result);
  assert.deepEqual(calls, [
    ['/api/generate', 'POST', { prompt:'Books' }],
    ['/api/refine', 'POST', { id:'books', instruction:'Add filters' }]
  ]);
  await assert.rejects(request('other', 'Add filters'), /Unexpected response/);
});

test('network, HTTP and malformed results cannot produce project actions', async () => {
  for (const [fetch, message] of [
    [async () => { throw new Error('Offline'); }, /Offline/],
    [async () => new Response('Unavailable', { status:503 }), /HTTP 503/],
    [async () => Response.json({ error:'Invalid prompt' }, { status:400 }), /Invalid prompt/],
    [async () => new Response('bad json'), /Unexpected response/],
    [async () => Response.json({ id:'books', preview:'/preview/other/' }), /Unexpected response/]
  ]) {
    await assert.rejects(helper('requestProject', { fetch })(null, 'Books'), message);
  }
});
