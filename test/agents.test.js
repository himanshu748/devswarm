import { test, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';

delete process.env.SIGNOZ_OTLP_ENDPOINT;
delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
process.env.HF_TOKEN = 'synthetic-test-token';
const { plan, planRefinement } = await import('../src/agents/planner.js');
const { generateFrontend, refineFrontend } = await import('../src/agents/frontend.js');
const { generateBackend, refineBackend } = await import('../src/agents/backend.js');
const { review } = await import('../src/agents/critic.js');
const { swarm } = await import('../src/telemetry.js');
const { ROLES, promoted, demote } = await import('../src/models.js');
afterEach(() => {
  for (const role of Object.keys(promoted)) demote(role);
});
after(() => swarm.shutdown());

const field = { name: 'title', type: 'string', rules: 'required' };
const build = {
  name: 'Garden', summary: 'List plants', archetype: 'app',
  api: [{ method: 'GET', path: '/plants', description: 'List plants' }],
  entities: [{ name: 'Seedling', fields: [field] }],
  pages: [{ name: 'Home', description: 'Plant list' }], sections: []
};
const scope = { targets: ['frontend'], change_summary: 'Compact layout', contract_changed: false, plan: build };
const issue = { target: 'frontend', severity: 'high', description: 'Missing sample row' };
const passed = { verdict: 'pass', issues: [] };
const html = '<main>Plants</main>';
const js = 'const plants = [];';

function stubReplies(t, ...replies) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const { messages } = JSON.parse(init.body);
    calls.push(messages);
    const content = replies.shift();
    assert.ok(content, 'unexpected extra model call');
    const data = { choices: [{ delta: { content }, finish_reason: 'stop' }] };
    return new Response('data: ' + JSON.stringify(data) + '\n\ndata: [DONE]\n\n');
  });
  return calls;
}

test('planner parses a fenced plan and refines an older plan without renaming it', async (t) => {
  const prompt = 'List garden plants';
  const instruction = 'Add a compact list view';
  const update = { ...scope, plan: { ...build, name: 'Renamed', compact: true } };
  const calls = stubReplies(t, '```json\n' + JSON.stringify(build) + '\n```', JSON.stringify(update));
  assert.deepEqual(await plan(prompt), build);
  assert.deepEqual(calls[0].map(m => m.role), ['system', 'user']);
  assert.equal(calls[0][1].content, prompt);

  const { sections, ...olderPlan } = build;
  const revised = await planRefinement(olderPlan, instruction);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].map(m => m.role), ['system', 'user']);
  assert.ok(calls[1][1].content.includes(olderPlan.name));
  assert.ok(calls[1][1].content.includes(instruction));
  assert.deepEqual(revised.targets, ['frontend']);
  assert.deepEqual(revised.plan, { ...build, compact: true });
});

for (const [role, language, code, generate, refine] of [
  ['frontend', 'html', html, generateFrontend, refineFrontend],
  ['backend', 'js', js, generateBackend, refineBackend]
]) {
  test(role + ' sends prior code only when supplied and parses fenced replies', async (t) => {
    const feedback = 'Handle empty plant lists';
    const instruction = 'Sort plants by name';
    const reply = '```' + language + '\n' + code + '\n```';
    const calls = stubReplies(t, reply, reply, reply, reply);
    assert.equal(await generate(build), code + '\n');
    assert.equal(await generate(build, feedback), code + '\n');
    assert.equal(await generate(build, feedback, code), code + '\n');
    assert.equal(await refine(build, instruction, code), code + '\n');

    assert.deepEqual(calls[0].map(m => m.role), ['system', 'user']);
    assert.ok(calls[0][1].content.includes('/plants'));
    assert.deepEqual(calls[1].map(m => m.role), ['system', 'user', 'user']);
    assert.ok(calls[1][2].content.includes(feedback));
    for (const [messages, request] of [[calls[2], feedback], [calls[3], instruction]]) {
      assert.deepEqual(messages.map(m => m.role), ['system', 'user', 'assistant', 'user']);
      assert.equal(messages[2].content, reply);
      assert.ok(messages[3].content.includes(request));
    }
  });
}

test('critic receives prior issues only on re-review', async (t) => {
  const issues = [{ issue: 'Missing sample row' }];
  const failed = { verdict: 'fail', issues: [issue] };
  const calls = stubReplies(t, JSON.stringify(failed), '```json\n' + JSON.stringify(passed) + '\n```');
  assert.deepEqual(await review(build, html, js, []), failed);
  assert.deepEqual(calls[0].map(m => m.role), ['system', 'user']);
  for (const part of ['/plants', 'Seedling', html, js]) assert.ok(calls[0][1].content.includes(part));
  assert.ok(calls[0].every(m => !m.content.includes(issues[0].issue)));

  assert.deepEqual(await review(build, html, js, issues), passed);
  assert.deepEqual(calls[1].slice(0, 2), calls[0]);
  assert.equal(calls[1][2].role, 'user');
  assert.ok(calls[1][2].content.includes(issues[0].issue));
  assert.match(calls[1][2].content, /contract conformance/i);
});

for (const [name, role, run, valid, invalid, path] of [
  ['plan', 'planner', () => plan('Garden'), build, { ...build, api: {} }, /plan\.api/],
  ['scope', 'planner', () => planRefinement(build, 'Compact'), scope,
    { ...scope, targets: ['frontend', 'unknown'] }, /targets\[1\]/],
  ['review', 'critic', () => review(build, html, js), passed,
    { ...passed, issues: [issue, { ...issue, severity: 'urgent' }] }, /issues\[1\]\.severity/]
]) {
  test(name + ' retries malformed JSON structures on the fallback model', async (t) => {
    const calls = stubReplies(t, JSON.stringify(invalid), JSON.stringify(valid));
    assert.deepEqual(await run(), valid);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[1], calls[0]);
    assert.equal(promoted[role].model, ROLES[role].fallback);
  });

  test(name + ' reports the failing field after two invalid replies', async (t) => {
    const calls = stubReplies(t, 'null', JSON.stringify(invalid));
    await assert.rejects(run(), path);
    assert.equal(calls.length, 2);
    assert.equal(promoted[role], undefined);
  });
}

test('a refinement must return a complete plan before merging with the saved plan', async (t) => {
  const { sections, ...partial } = build;
  const calls = stubReplies(t, JSON.stringify({ ...scope, plan: partial }), JSON.stringify(scope));
  assert.deepEqual(await planRefinement(build, 'Compact'), scope);
  assert.equal(calls.length, 2);
});

const contractCases = [
  ['a new route', { api: [...build.api, { method: 'POST', path: '/plants', description: 'Add a plant' }] }, true],
  ['a removed route', { api: [] }, true],
  ['a new entity', { entities: [...build.entities, { name: 'Bed', fields: [field] }] }, true],
  ['a stricter field', { entities: [{ name: 'Seedling', fields: [{ ...field, rules: 'required, 1 to 80 characters' }] }] }, true],
  ['a new property of a route', { api: [{ ...build.api[0], auth: true }] }, true],
  ['the same contract in another order', { api: [{ description: 'List plants', path: '/plants', method: 'get' }] }, false],
  ['only visual parts', { pages: [{ name: 'Home', description: 'Compact list' }], sections: [{ name: 'Hero', purpose: 'Greet' }], design_direction: 'Moss green' }, false]
];
for (const [name, change, changed] of contractCases) {
  test(`refinement scope follows the plans for ${name}`, async (t) => {
    const updated = { ...build, ...change };
    // Whatever the model says, one call is enough.
    const calls = stubReplies(t, ...[true, false].map(flag => JSON.stringify({ ...scope, contract_changed: flag, plan: updated })));
    for (const flag of [true, false]) {
      const revised = await planRefinement(build, 'Change it');
      assert.equal(revised.contract_changed, changed, `flag ${flag}`);
      assert.deepEqual(revised.targets, changed ? ['frontend', 'backend'] : ['frontend'], `flag ${flag}`);
      assert.deepEqual(revised.plan, updated);
    }
    assert.equal(calls.length, 2);
  });
}

test('a correct contract change keeps its targets', async (t) => {
  const plan = { ...build, api: [...build.api, { method: 'DELETE', path: '/plants/:id', description: 'Remove a plant' }] };
  const correct = { ...scope, contract_changed: true, targets: ['backend'], plan };
  stubReplies(t, JSON.stringify(correct));
  assert.deepEqual(await planRefinement(build, 'Let me delete plants'), correct);
});

test('list order does not change the contract, and a repeated entry does not hide a missing one', async (t) => {
  const other = { name: 'notes', type: 'string', rules: 'optional' };
  const withFields = (...fields) => ({ ...build, entities: [{ name: 'Seedling', fields }] });
  stubReplies(t, JSON.stringify({ ...scope, plan: withFields(other, field) }), JSON.stringify({ ...scope, plan: withFields(field, field) }));
  assert.equal((await planRefinement(withFields(field, other), 'Compact')).contract_changed, false);
  assert.equal((await planRefinement(withFields(field, other), 'Compact')).contract_changed, true);
});

test('filling in what an older plan lacks is not a contract change', async (t) => {
  const older = { ...build, entities: [{ name: 'Seedling', fields: [{ name: 'title', type: 'string' }] }] };
  const { entities, ...oldest } = build;
  const added = { ...build, api: [...build.api, { method: 'POST', path: '/plants', description: 'Add a plant' }] };
  stubReplies(t, JSON.stringify(scope), JSON.stringify(scope),
    JSON.stringify({ ...scope, contract_changed: true }), JSON.stringify({ ...scope, plan: added }));
  assert.deepEqual(await planRefinement(older, 'Compact'), scope);
  assert.deepEqual(await planRefinement(oldest, 'Compact'), scope);
  // With no entities to compare with, the model's flag counts.
  const flagged = await planRefinement(oldest, 'Add notes');
  assert.deepEqual([flagged.contract_changed, flagged.targets], [true, ['frontend', 'backend']]);
  // A part that is there is still compared.
  assert.equal((await planRefinement(oldest, 'Add plants')).contract_changed, true);
});

test('a property added inside a route body is a contract change, whatever its name', async (t) => {
  const withBody = body => ({ ...build, api: [{ method: 'POST', path: '/plants', description: 'Add a plant', body }] });
  const saved = withBody({ title: 'string' });
  for (const name of ['description', 'type', 'fields']) {
    stubReplies(t, JSON.stringify({ ...scope, plan: withBody({ title: 'string', [name]: 'string' }) }));
    const revised = await planRefinement(saved, 'Store more');
    assert.deepEqual([revised.contract_changed, revised.targets], [true, ['frontend', 'backend']], name);
  }
});

test('planner checks every nested field and accepts empty lists and extra properties', async (t) => {
  const bad = { ...build, entities: [{ name: 'Plant', fields: [field, { name: 'n', type: 'number' }] }] };
  const empty = { ...build, api: [], entities: [], pages: [], custom: true };
  const calls = stubReplies(t, JSON.stringify(bad), JSON.stringify(empty));
  assert.deepEqual(await plan('Empty garden'), empty);
  assert.equal(calls.length, 2);
});

test('planner rejects routes without a description and non-boolean scope flags', async (t) => {
  const route = { method: 'GET', path: '/plants' };
  const calls = stubReplies(t, JSON.stringify({ ...build, api: [route] }), JSON.stringify(build),
    JSON.stringify({ ...scope, contract_changed: 'false' }), JSON.stringify(scope));
  assert.deepEqual(await plan('Garden'), build);
  assert.deepEqual(await planRefinement(build, 'Compact'), scope);
  assert.equal(calls.length, 4);
});

test('critic rejects unknown verdicts and targets before returning issues', async (t) => {
  const calls = stubReplies(t, JSON.stringify({ verdict: 'maybe', issues: [] }),
    JSON.stringify({ verdict: 'fail', issues: [{ ...issue, target: 'both' }] }));
  await assert.rejects(review(build, html, js), /issues\[0\]\.target/);
  assert.equal(calls.length, 2);
});

test('a failed review needs a high severity issue to justify regeneration', async (t) => {
  const low = { ...issue, severity: 'low' };
  const calls = stubReplies(t, JSON.stringify({ verdict: 'fail', issues: [] }),
    JSON.stringify({ verdict: 'fail', issues: [low] }));
  await assert.rejects(review(build, html, js), /high/);
  assert.equal(calls.length, 2);
});

test('a fallback re-review keeps the prior findings and can pass with minor issues', async (t) => {
  const result = { verdict: 'pass', issues: [{ ...issue, severity: 'low' }] };
  const calls = stubReplies(t, JSON.stringify({ verdict: 'pass', issues: {} }), JSON.stringify(result));
  assert.deepEqual(await review(build, html, js, [issue]), result);
  assert.equal(calls.length, 2);
  assert.ok(calls[0][2].content.includes(issue.description));
  assert.deepEqual(calls[1], calls[0]);
  assert.equal(promoted.critic.model, ROLES.critic.fallback);
});
