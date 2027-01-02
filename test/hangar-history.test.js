import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const html = await readFile(new URL('../ui/app.html', import.meta.url), 'utf8');
const section = html.slice(html.indexOf('// Hangar:'), html.indexOf('// The locked contract')).trimEnd();
const script = section.replace(/loadHangar\(\);$/, '({ initial: loadHangar(), refresh: loadHangar });');
const response = (apps) => ({ ok: true, json: async () => ({ apps }) });

function openHangar(fetch) {
  const status = { textContent: '' };
  const cards = {
    children: [],
    get childElementCount() { return this.children.length; },
    querySelectorAll() { return [...this.children]; },
    appendChild(card) { this.children.push(card); }
  };
  const attributes = new Map();
  const retry = {
    hidden: true,
    addEventListener(_event, listener) { this.activate = listener; },
    setAttribute(name, value) { attributes.set(name, value); },
    getAttribute(name) { return attributes.get(name); },
    removeAttribute(name) { attributes.delete(name); }
  };
  const elements = { hangar: cards, 'hangar-status': status, 'hangar-retry': retry };
  const { initial, refresh } = runInNewContext(script, {
    demoMode: false, fetch, window: {}, SIGNOZ_URL: 'http://example.test',
    esc: String,
    validSavedId: () => true,
    document: {
      getElementById: (id) => elements[id],
      createElement: () => ({
        querySelector: () => null,
        remove() { cards.children = cards.children.filter((card) => card !== this); }
      })
    }
  });
  return { initial, refresh, status, cards, retry };
}

test('shows loading before intentionally empty history', async () => {
  const view = openHangar(async () => response([]));
  assert.match(view.status.textContent, /Loading/);
  await view.initial;
  assert.match(view.status.textContent, /Your first build will appear here/);
  assert.equal(view.cards.childElementCount, 0);
  assert.equal(view.retry.hidden, true);
});

test('recovers from malformed JSON with a retry', async () => {
  const results = [
    { ok: true, json: async () => { throw new SyntaxError('invalid JSON'); } },
    response([{ id: 'sample-app' }])
  ];
  const view = openHangar(async () => results.shift());
  await view.initial;
  assert.match(view.status.textContent, /Could not load/);
  assert.equal(view.retry.hidden, false);
  await view.retry.activate();
  assert.equal(view.status.textContent, '');
  assert.match(view.cards.children[0].innerHTML, /href="#saved\/sample-app"/);
  assert.equal(view.retry.hidden, true);
});

test('retains cards during a refresh and after an HTTP error', async () => {
  const results = [
    response([{ id: 'first-app' }]),
    { ok: false, json: async () => ({ apps: [] }) },
    response([{ id: 'second-app' }])
  ];
  const view = openHangar(async () => results.shift());
  await view.initial;
  const first = view.cards.children[0];
  const refresh = view.refresh();
  assert.match(view.status.textContent, /Refreshing/);
  assert.equal(view.cards.children[0], first);
  await refresh;
  assert.match(view.status.textContent, /Showing previous apps/);
  assert.equal(view.cards.children[0], first);
  assert.equal(view.retry.hidden, false);
  await view.retry.activate();
  assert.match(view.cards.children[0].innerHTML, /second-app/);
  assert.equal(view.retry.hidden, true);
});

test('an older failed request cannot replace a newer result', async () => {
  let finish;
  const replies = [new Promise((resolve) => { finish = resolve; }), response([{ id: 'newest-app' }])];
  const view = openHangar(async () => replies.shift());
  await view.refresh();
  finish({ ok: false });
  await view.initial;
  assert.match(view.cards.children[0].innerHTML, /newest-app/);
  assert.equal(view.retry.hidden, true);
});

test('generation cards label the same review and keep original build retries separate', async () => {
  const view = openHangar(async () => response([
    { id: 'initial', verdict: 'fail', catches: 2, regenerations: 2,
      current_review: { source: 'generation', verdict: 'fail', catches: 2 }, build_regenerations: 2 },
    { id: 'refined-pass', verdict: 'pass', catches: 99, regenerations: 2, refinements: 1,
      current_review: { source: 'refinement', verdict: 'pass', catches: 0 }, build_regenerations: 2 },
    { id: 'refined-fail', verdict: 'fail', catches: 0, regenerations: 0, refinements: 1,
      current_review: { source: 'refinement', verdict: 'fail', catches: 1 }, build_regenerations: 0 },
    { id: 'unknown', verdict: 'pass', catches: 99, regenerations: '<synthetic>', refinements: 1,
      current_review: { source: 'refinement', verdict: null, catches: null }, build_regenerations: null },
    { id: 'missing-catches', verdict: 'pass', catches: 99,
      current_review: { source: 'refinement', verdict: 'pass', catches: null }, build_regenerations: 1 },
    { id: 'malformed', verdict: 'pass',
      current_review: { source: 'generation', verdict: '<bad>', catches: '<bad>' }, build_regenerations: '<bad>' }
  ]));
  await view.initial;
  const [initial, passing, failing, unknown, missingCatches, malformed] = view.cards.children.map(card => card.innerHTML);
  assert.match(initial, /2 build catches/);
  assert.match(initial, /2 build regens/);
  assert.match(passing, /class="verdict pass">pass/);
  assert.match(passing, /0 latest refinement catches/);
  assert.match(passing, /2 build regens/);
  assert.doesNotMatch(passing, /99 (?:build|latest refinement|catches)/);
  assert.match(failing, /class="verdict fail">fail/);
  assert.match(failing, /1 latest refinement catch/);
  assert.match(failing, /0 build regens/);
  assert.match(unknown, /class="verdict none">review unknown/);
  assert.doesNotMatch(unknown, /99 (?:build|latest refinement|catches)|<synthetic>|null regen/);
  assert.match(missingCatches, /latest refinement catches unknown/);
  assert.match(missingCatches, /1 build regen/);
  assert.doesNotMatch(missingCatches, /99 (?:build|latest refinement|catches)/);
  assert.doesNotMatch(malformed, /<bad>/);
});
