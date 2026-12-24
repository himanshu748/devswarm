import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { brotliCompressSync, deflateSync, gzipSync } from 'node:zlib';
import { sendPreview } from '../src/preview.js';

function preview(headers, statusCode = 200, method = 'GET') {
  const upstream = Object.assign(new PassThrough(), { headers, statusCode, req: { method } });
  const response = new PassThrough();
  response.writeHead = (status, sent) => Object.assign(response, { status, headers: sent });
  sendPreview(upstream, response, 'fixture');
  return { upstream, response };
}

const html = '<html><head lang="en"><title>café</title></head></html>';
const gzip = { 'content-type': 'text/html; charset=utf-8', 'content-encoding': 'gzip' };

test('preview decodes gzip HTML and updates headers for the injected bytes', async () => {
  const bytes = gzipSync(html);
  const { upstream, response } = preview({
    ...gzip, 'content-length': String(bytes.length), etag: '"original"',
    'last-modified': 'Sun, 01 Nov 2026 12:00:00 GMT', 'cache-control': 'private'
  });
  upstream.write(bytes.subarray(0, 7));
  upstream.end(bytes.subarray(7));
  const body = await buffer(response);
  assert.equal(response.status, 200);
  assert.match(body.toString(), /<head lang="en"><script>.*?\/preview\/fixture/s);
  assert.ok(body.toString().endsWith('</script><title>café</title></head></html>'));
  assert.equal(Number(response.headers['content-length']), body.length);
  assert.equal(response.headers['cache-control'], 'private');
  for (const name of ['content-encoding', 'etag', 'last-modified', 'transfer-encoding']) {
    assert.equal(response.headers[name], undefined);
  }
});

test('identity, deflate and Brotli HTML produce the same preview', async () => {
  const previews = [];
  for (const [encoding, bytes] of [
    ['identity', Buffer.from(html)], ['deflate', deflateSync(html)], ['br', brotliCompressSync(html)]
  ]) {
    const { upstream, response } = preview({
      ...gzip, 'content-encoding': encoding, 'transfer-encoding': 'chunked'
    });
    upstream.end(bytes);
    previews.push((await buffer(response)).toString());
    assert.equal(response.headers['transfer-encoding'], undefined);
    assert.equal(response.headers['content-encoding'], undefined);
  }
  assert.match(previews[0], /<script>/);
  assert.equal(new Set(previews).size, 1);
});

test('HEAD keeps upstream representation metadata without decoding a body', async () => {
  const headers = { ...gzip, 'content-length': '120' };
  const { upstream, response } = preview(headers, 200, 'HEAD');
  upstream.end();
  assert.equal((await buffer(response)).length, 0);
  assert.deepEqual(response.headers, headers);
});

test('non-HTML, partial and unsupported encodings stream before upstream ends', async () => {
  for (const [headers, status] of [
    [{ ...gzip, 'content-type': 'application/octet-stream' }, 200],
    [{ 'content-type': 'text/event-stream' }, 200],
    [gzip, 206],
    [{ ...gzip, 'content-encoding': 'unknown' }, 200]
  ]) {
    const { upstream, response } = preview(headers, status);
    const bytes = gzipSync(html);
    upstream.write(bytes);
    assert.equal(response.status, status);
    assert.deepEqual(response.read(), bytes);
    assert.equal(response.headers['content-encoding'], headers['content-encoding']);
    upstream.end();
  }
});

test('corrupt or over-limit HTML returns a clean gateway error', async () => {
  const oversized = Buffer.alloc(8 * 1024 * 1024 + 1);
  for (const [headers, bytes] of [
    [gzip, Buffer.from('broken gzip')], [gzip, gzipSync(oversized)], [{ 'content-type': 'text/html' }, oversized]
  ]) {
    const { upstream, response } = preview(headers);
    upstream.end(bytes);
    await buffer(response);
    assert.equal(response.status, 502);
    assert.equal(response.headers['content-encoding'], undefined);
  }
});
