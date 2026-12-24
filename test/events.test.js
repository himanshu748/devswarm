import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, get } from 'node:http';
import express from 'express';
import { bus, emit } from '../src/bus.js';
import { registerEvents } from '../src/events.js';

test('GET /api/events delivers a frame and releases each disconnected client', { timeout: 10000 }, async (t) => {
  const app = express();
  registerEvents(app);
  const server = createServer(app);
  const intervals = t.mock.method(globalThis, 'setInterval');
  const clears = t.mock.method(globalThis, 'clearInterval');
  const baseline = bus.listenerCount('event');
  t.after(() => {
    server.close();
    server.closeAllConnections();
    // A failed cleanup assertion must not leave a heartbeat running in CI.
    for (const call of intervals.mock.calls) clearInterval(call.result);
  });

  server.listen(0, '127.0.0.1');
  await once(server, 'listening', { signal: AbortSignal.timeout(2000) });
  const url = `http://127.0.0.1:${server.address().port}/api/events`;

  for (let cycle = 0; cycle < 3; cycle++) {
    const signal = AbortSignal.timeout(2000);
    const incoming = once(server, 'request', { signal });
    const client = get(url, { signal, agent: false });
    const [[req], [res]] = await Promise.all([incoming, once(client, 'response', { signal })]);
    assert.equal(res.statusCode, 200);
    assert.match(res.headers['content-type'], /^text\/event-stream(?:;|$)/);
    assert.equal(bus.listenerCount('event'), baseline + 1);
    assert.equal(intervals.mock.callCount(), cycle + 1);
    const beat = intervals.mock.calls[cycle].result;
    const cleared = () => clears.mock.calls.some(call => call.arguments[0] === beat);

    const published = once(bus, 'event', { signal });
    emit('progress', { cycle, message: 'ação\nready' });
    const [event] = await published;
    let frame = '';
    res.setEncoding('utf8');
    for await (const chunk of res.iterator({ destroyOnReturn: false })) {
      frame += chunk;
      if (frame.includes('\n\n')) break;
    }
    assert.equal(frame, `data: ${JSON.stringify(event)}\n\n`);
    assert.equal(cleared(), false, 'heartbeat still active');

    // events.once(req, 'close') rejects on the expected ECONNRESET before close.
    const closed = new Promise(resolve => req.once('close', resolve));
    res.destroy();
    await closed;
    assert.equal(bus.listenerCount('event'), baseline);
    assert.ok(cleared(), 'heartbeat cleared');
  }
});
