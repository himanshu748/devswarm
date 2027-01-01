import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

delete process.env.SIGNOZ_OTLP_ENDPOINT;
delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
delete process.env.SIGNOZ_API_TOKEN;
process.env.HF_TOKEN = 'synthetic-test-token';
const previousCwd = process.cwd();
const work = await mkdtemp(path.join(tmpdir(), 'devswarm-generation-'));
process.chdir(work);
const { generate } = await import('../src/orchestrator.js');
const { swarm } = await import('../src/telemetry.js');
const { bus } = await import('../src/bus.js');
after(async () => {
  await swarm.shutdown();
  process.chdir(previousCwd);
  await rm(work, { recursive: true, force: true });
});

const frontend = '```html\n<html><head></head><body>Test</body></html>\n```';
const backend = '```js\napp.use(express.static("public"));\n```';
const failedReview = JSON.stringify({ verdict: 'fail', issues: [
  { target: 'backend', severity: 'high', description: 'Synthetic contract defect' }
] });
const passedReview = JSON.stringify({ verdict: 'pass', issues: [] });

for (const [name, reviews, regenerations] of [
  ['first review passes', [passedReview], 0],
  ['one regeneration passes', [failedReview, passedReview], 1],
  ['two regenerations pass', [failedReview, failedReview, passedReview], 2],
  ['retry budget exhausted', [failedReview, failedReview, failedReview], 2]
]) {
  test(name, async (t) => {
    const plan = { name, summary: 'Synthetic test app', api: [], entities: [] };
    const replies = [JSON.stringify(plan), frontend, backend];
    reviews.forEach((review, index) => {
      replies.push(review);
      if (index < regenerations) replies.push(backend);
    });
    const expectedCalls = replies.length;
    const fetch = t.mock.method(globalThis, 'fetch', async () => {
      const content = replies.shift();
      assert.ok(content, 'unexpected extra model call');
      const data = { choices: [{ delta: { content }, finish_reason: 'stop' }] };
      return new Response('data: ' + JSON.stringify(data) + '\n\ndata: [DONE]\n\n');
    });
    let rootAttributes;
    const task = swarm.task;
    t.mock.method(swarm, 'task', (name, attrs, run) => task(name, attrs, async (span) => {
      const result = await run(span);
      rootAttributes = span.attributes;
      return result;
    }));
    const events = [];
    const busEvents = [];
    const capture = (event) => { if (event.type === 'stage') busEvents.push(event); };
    bus.on('event', capture);
    t.after(() => bus.off('event', capture));

    const result = await generate('Synthetic prompt', (event) => events.push(event));
    const saved = JSON.parse(await readFile(path.join(work, 'generated', result.id, 'review.json'), 'utf8'));
    const expectedVerdict = JSON.parse(reviews.at(-1)).verdict;
    assert.equal(result.verdict, expectedVerdict);
    assert.equal(saved.verdict, expectedVerdict);
    assert.equal(result.regenerations, regenerations);
    assert.equal(saved.regenerations, regenerations);
    assert.equal(rootAttributes['devswarm.generation.regenerations'], regenerations);
    assert.equal(rootAttributes['devswarm.generation.verdict'], expectedVerdict);
    for (const feed of [events, busEvents]) {
      assert.deepEqual(feed.filter(e => e.stage === 'review').map(e => e.attempt),
        reviews.map((_, i) => i + 1));
      assert.deepEqual(feed.filter(e => e.stage === 'regenerating').map(e => e.attempt),
        Array.from({ length: regenerations }, (_, i) => i + 1));
    }
    assert.equal(fetch.mock.callCount(), expectedCalls);
    assert.deepEqual(replies, []);
  });
}
