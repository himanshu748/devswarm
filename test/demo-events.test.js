import { test } from 'node:test';
import assert from 'node:assert/strict';
import { demoEvents } from '../ui/demo-events.js';

test('synthetic success shows parallel work, fallback, catch, repair and completion', () => {
  const events = demoEvents('success').map(([, event]) => event);
  const index = (type, role) => events.findIndex(event => event.type === type && (!role || event.role === role));
  assert.ok(index('llm_start', 'frontend') < index('llm_start', 'backend'));
  assert.ok(index('llm_start', 'backend') < index('llm_end', 'frontend'));
  assert.ok(index('fallback', 'backend') < index('llm_end', 'backend'));
  assert.ok(index('critic_catch') < events.findIndex(event => event.stage === 'regenerating'));
  assert.deepEqual(events.at(-1), { type: 'done', verdict: 'pass', regenerations: 1, catches: 1, name: 'example-book-club' });
  assert.equal(events.filter(event => event.type === 'llm_end').reduce((sum, event) => sum + event.in + event.out, 0), 2640);
  assert.ok(events.every(event => !('traceId' in event) && !('preview' in event)));
});

test('synthetic failure is terminal and does not create a fake app', () => {
  const events = demoEvents('failure').map(([, event]) => event);
  assert.equal(events.at(-1).type, 'generation_error');
  assert.ok(!events.some(event => event.type === 'done' || 'preview' in event || 'traceId' in event));
  assert.throws(() => demoEvents('unknown'), /Unknown replay scenario/);
  assert.deepEqual(demoEvents('failure'), demoEvents('failure'));
});
