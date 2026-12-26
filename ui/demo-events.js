// Local, synthetic UI fixtures. These never enter the server event bus or telemetry.
const stage = (stage, details = {}) => ({ type: 'stage', stage, ...details });
const start = (role, model) => ({ type: 'llm_start', role, model });
const end = (role, model, ms, input, output) => ({ type: 'llm_end', role, model, ms, in: input, out: output });

export function demoEvents(scenario) {
  if (scenario !== 'success' && scenario !== 'failure') throw new Error('Unknown replay scenario');
  const plan = { name: 'example-book-club', api: [{ method: 'GET' }, { method: 'POST' }] };
  const events = [
    [0, stage('planning')],
    [100, start('planner', 'example-planner')],
    [400, end('planner', 'example-planner', 400, 120, 80)],
    [100, stage('planned', { plan })],
    [100, stage('codegen')],
    [50, start('frontend', 'example-frontend')],
    [50, start('backend', 'example-backend')],
    [200, { type: 'fallback', role: 'backend', to: 'example-fallback' }]
  ];
  if (scenario === 'failure') return events.concat([
    [500, { type: 'generation_error', reason: 'Synthetic provider unavailable; no request was made.' }]
  ]);
  return events.concat([
    [400, end('frontend', 'example-frontend', 650, 300, 450)],
    [100, end('backend', 'example-fallback', 700, 350, 500)],
    [100, stage('review', { attempt: 1 })],
    [50, start('critic', 'example-critic')],
    [350, end('critic', 'example-critic', 350, 200, 100)],
    [50, { type: 'critic_catch', target: 'frontend', description: 'Synthetic example: empty-state copy needs a label.' }],
    [600, stage('regenerating', { attempt: 1 })],
    [50, start('frontend', 'example-frontend')],
    [400, end('frontend', 'example-frontend', 400, 160, 140)],
    [100, stage('review', { attempt: 2 })],
    [50, start('critic', 'example-critic')],
    [300, end('critic', 'example-critic', 300, 180, 60)],
    [200, { type: 'done', verdict: 'pass', regenerations: 1, catches: 1, name: plan.name }]
  ]);
}
