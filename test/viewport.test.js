import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeViewport } from '../src/viewport.js';

const viewport = '<meta name="viewport" content="width=device-width, initial-scale=1">';

test('inserts the viewport inside an attributed head without changing its tag', () => {
  const head = `<!doctype html><html><HEAD data-note="A > B" lang='en'>`;
  const rest = '<title>Example</title></HEAD><body><p>Page</p></body></html>';
  assert.equal(normalizeViewport(head + rest), head + '\n' + viewport + rest);
});

test('keeps a valid viewport with other layout directives and removes duplicates', () => {
  const meta = `<META CONTENT='WIDTH=device-width, initial-scale=1.0, viewport-fit=cover' NAME=Viewport>`;
  const head = '<head><meta charset="utf-8">';
  assert.equal(normalizeViewport(head + meta + viewport + '</head>'), head + meta + '</head>');
  assert.equal(normalizeViewport(head + meta + '</head>'), head + meta + '</head>');
});

test('replaces an invalid viewport and leaves unrelated metadata intact', () => {
  const other = '<meta name="description" content="Example viewport settings">';
  const bad = `<meta content='width=480' name="VIEWPORT">`;
  const fixed = `<meta content='width=device-width, initial-scale=1' name="VIEWPORT">`;
  assert.equal(normalizeViewport('<head>' + other + bad + '</head>'), '<head>' + other + fixed + '</head>');
});

test('normalizes conflicting width and scale directives without changing other metadata', () => {
  const meta = `<meta name="viewport" content="width=device-width, WIDTH=980; initial-scale=1.0, INITIAL-SCALE=2, viewport-fit=cover" data-note="mobile">`;
  const fixed = `<meta name="viewport" content="width=device-width, WIDTH=device-width; initial-scale=1.0, INITIAL-SCALE=1, viewport-fit=cover" data-note="mobile">`;
  assert.equal(normalizeViewport('<head>' + meta + '</head>'), '<head>' + fixed + '</head>');
});

test('preserves matching directives in a single viewport tag', () => {
  const meta = `<meta name="viewport" content="width=device-width, WIDTH=DEVICE-WIDTH; initial-scale=1, INITIAL-SCALE=1.00, viewport-fit=cover">`;
  assert.equal(normalizeViewport('<head>' + meta + '</head>'), '<head>' + meta + '</head>');
});

test('normalizes a bare fixed width and preserves adjacent attributes', () => {
  const html = '<head><meta name=viewport content=width=980 data-note=mobile></head>';
  const fixed = '<head><meta name=viewport content="width=device-width, initial-scale=1" data-note=mobile></head>';
  assert.equal(normalizeViewport(html), fixed);
});

test('keeps a bare device-width directive unchanged', () => {
  const html = '<head><meta name=viewport content=width=device-width></head>';
  assert.equal(normalizeViewport(html), html);
});

test('leaves headless fragments alone and ignores markup in comments and raw text', () => {
  const fragment = '<main>Example</main>';
  assert.equal(normalizeViewport(fragment), fragment);
  const untouched = `<!-- <head>${viewport}</head> --><script type="application/json">"${viewport}"</script>`;
  assert.equal(normalizeViewport(untouched + '<head></head>'), untouched + '<head>\n' + viewport + '</head>');
});
