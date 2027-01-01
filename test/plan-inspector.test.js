import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const html = await readFile(new URL('../ui/app.html', import.meta.url), 'utf8');
const escape = html.match(/^const esc = .*$/m)[0];
const start = html.indexOf('let planRequest = 0;');
const end = html.indexOf("document.addEventListener('click', (ev) => {", start);
const inspector = html.slice(start, end);

function setup(fetchImpl) {
  const body = { innerHTML: '' };
  const title = { textContent: '' };
  let onClose;
  const elements = {
    'plan-panel': {
      showModal() {},
      addEventListener(type, handler) { if (type === 'close') onClose = handler; }
    },
    'plan-body': body,
    'plan-title': title
  };
  const sandbox = {
    fetch: fetchImpl,
    document: { getElementById: (id) => elements[id] }
  };
  runInNewContext([escape, inspector].join('\n'), sandbox);
  return { body, title, showPlan: sandbox.showPlan, close: () => onClose() };
}

async function render(api) {
  const { body, showPlan } = setup(async () => ({ json: async () => ({ api }) }));
  await showPlan('test-plan');
  return body.innerHTML;
}

function deferredPlans() {
  const pending = new Map();
  const fetchImpl = (url) => new Promise((resolve, reject) => {
    const id = decodeURIComponent(url.split('/')[3]);
    pending.set(id, {
      resolve: (plan) => resolve({ json: async () => plan }),
      reject
    });
  });
  return { fetchImpl, pending };
}

test('shows the planner description with method and path as text', async () => {
  const body = await render([{
    method: 'GET', path: '/plants', description: 'List <Plant> & garden records.', purpose: 'Old wording.'
  }]);
  assert.match(body, /<b>GET<\/b> \/plants <span class="dim">List &lt;Plant&gt; &amp; garden records\.<\/span>/);
  assert.doesNotMatch(body, /Old wording\.|<Plant>/);
});

test('keeps rows without a description and displays legacy purpose text', async () => {
  const body = await render([
    { method: 'GET', path: '/health' },
    { method: 'POST', path: '/plants', purpose: "Save a gardener's entry." }
  ]);
  assert.match(body, /<b>GET<\/b> \/health<\/li>/);
  assert.match(body, /<b>POST<\/b> \/plants <span class="dim">Save a gardener&#39;s entry\.<\/span>/);
});

test('a late plan does not overwrite the newer selection', async () => {
  const { fetchImpl, pending } = deferredPlans();
  const { body, title, showPlan, close } = setup(fetchImpl);
  const first = showPlan('plan-a');
  close();
  const second = showPlan('plan-b');
  pending.get('plan-b').resolve({ summary: 'Plan B summary' });
  await second;
  pending.get('plan-a').resolve({ summary: 'Plan A summary' });
  await first;
  assert.equal(title.textContent, 'plan-b');
  assert.match(body.innerHTML, /Plan B summary/);
  assert.doesNotMatch(body.innerHTML, /Plan A summary/);
});

test('a late error is ignored and the newest error still renders', async () => {
  const { fetchImpl, pending } = deferredPlans();
  const { body, showPlan, close } = setup(fetchImpl);
  const first = showPlan('plan-a');
  close();
  const second = showPlan('plan-b');
  pending.get('plan-b').resolve({ summary: 'Plan B summary' });
  await second;
  pending.get('plan-a').reject(new Error('Plan A failed'));
  await first;
  assert.match(body.innerHTML, /Plan B summary/);
  assert.doesNotMatch(body.innerHTML, /Plan A failed/);

  const failing = setup(async () => ({ json: async () => ({ error: 'No plan found' }) }));
  await failing.showPlan('missing-plan');
  assert.match(failing.body.innerHTML, /No plan found/);
});
