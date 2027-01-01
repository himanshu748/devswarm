import { promisify } from 'node:util';
import { brotliDecompress, gunzip, inflate } from 'node:zlib';

// Cap both the wire body and the decoded HTML before injecting the shim.
const maxHtmlBytes = 8 * 1024 * 1024;
const decoders = new Map([
  ['gzip', promisify(gunzip)],
  ['deflate', promisify(inflate)],
  ['br', promisify(brotliDecompress)]
]);

async function readHtml(upstream, decode) {
  const chunks = [];
  let size = 0;
  for await (const chunk of upstream) {
    size += chunk.length;
    if (size > maxHtmlBytes) throw new Error('Preview HTML exceeds the buffer limit');
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks, size);
  return decode ? decode(bytes, { maxOutputLength: maxHtmlBytes }) : bytes;
}

// Injected into previewed HTML only; the artifact on disk is never modified.
const previewShim = (id) => `<script>(function(){var P='/preview/${id}',f=window.fetch;
window.fetch=function(input,init){try{
if(typeof input==='string'&&input.charAt(0)==='/'&&input.indexOf('/api/')===0)input=P+input;
else if(input&&input.url){var u=new URL(input.url,location.origin);
if(u.pathname.indexOf('/api/')===0)input=new Request(P+u.pathname+u.search,input);}
}catch(e){}return f.call(window,input,init);};})();</script>`;

export async function sendPreview(ur, res, id) {
  const headers = { ...ur.headers };
  if (headers.location?.startsWith('/')) headers.location = `/preview/${id}${headers.location}`;
  // Generated apps call their API at an absolute /api/... path, which is
  // correct when they are deployed at a domain root but resolves to
  // DevSwarm itself under /preview/:id. Left alone the app 404s and
  // silently drops into its localStorage fallback, so the preview looks
  // fine while the real backend is never touched. Rewriting fetch here
  // keeps the shipped artifact correct and makes the preview honest.
  const encoding = (headers['content-encoding'] || 'identity').trim().toLowerCase();
  const decode = decoders.get(encoding);
  if (!/^text\/html(?:\s*;|$)/i.test(headers['content-type'] || '') ||
      ur.req?.method === 'HEAD' || [204, 205, 206, 304].includes(ur.statusCode) ||
      (encoding !== 'identity' && !decode)) {
    res.writeHead(ur.statusCode, headers);
    ur.pipe(res);
    return;
  }

  let bytes;
  try {
    bytes = await readHtml(ur, decode);
  } catch {
    if (!res.headersSent && !res.destroyed) {
      res.writeHead(502, { 'content-type': 'text/plain' });
      res.end('Invalid or oversized preview HTML');
    }
    return;
  }
  if (res.destroyed || res.headersSent) return;
  const html = bytes.toString('utf8').replace(/<head(\s[^>]*)?>/i, `$&${previewShim(id)}`);
  for (const name of ['content-encoding', 'transfer-encoding', 'etag', 'last-modified',
    'content-md5', 'digest', 'content-digest', 'repr-digest', 'accept-ranges', 'trailer']) {
    delete headers[name];
  }
  headers['content-length'] = Buffer.byteLength(html);
  res.writeHead(ur.statusCode, headers);
  res.end(html);
}
