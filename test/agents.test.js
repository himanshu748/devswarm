import { test, after } from 'node:test';
import assert from 'node:assert/strict';

delete process.env.SIGNOZ_OTLP_ENDPOINT;
delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
process.env.HF_TOKEN = 'synthetic-test-token';
const { plan, planRefinement } = await import('../src/agents/planner.js');
const { generateFrontend, refineFrontend } = await import('../src/agents/frontend.js');
const { generateBackend, refineBackend } = await import('../src/agents/backend.js');
const { review } = await import('../src/agents/critic.js');
const { swarm } = await import('../src/telemetry.js');
after(() => swarm.shutdown());

const build = { name: 'Garden', api: [{ path: '/plants' }], entities: [{ name: 'Seedling' }] };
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

test('planner parses the initial plan and limits refinements to known targets', async (t) => {
  const prompt = 'List garden plants';
  const instruction = 'Add a compact list view';
  const update = { targets: ['frontend', 'unknown'], plan: { name: 'Renamed', compact: true } };
  const calls = stubReplies(t, '```json\n' + JSON.stringify(build) + '\n```', JSON.stringify(update));
  assert.deepEqual(await plan(prompt), build);
  assert.deepEqual(calls[0].map(m => m.role), ['system', 'user']);
  assert.equal(calls[0][1].content, prompt);

  const revised = await planRefinement(build, instruction);
  assert.deepEqual(calls[1].map(m => m.role), ['system', 'user']);
  assert.ok(calls[1][1].content.includes(build.name));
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
  const failed = { verdict: 'fail', issues };
  const passed = { verdict: 'pass', issues: [] };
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
