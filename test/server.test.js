import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { createServer as createHttpServer } from 'node:http';
import { mkdtemp, mkdir, copyFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';

const root = fileURLToPath(new URL('../', import.meta.url));

async function unusedPort() {
  const socket = createServer();
  await new Promise((resolve, reject) => {
    socket.once('error', reject);
    socket.listen(0, '127.0.0.1', resolve);
  });
  const { port } = socket.address();
  await new Promise((resolve) => socket.close(resolve));
  return port;
}

test('startup reports an occupied loopback port and exits', async (t) => {
  const blocker = createServer();
  const listening = once(blocker, 'listening');
  blocker.listen(0, '127.0.0.1');
  await listening;
  t.after(() => new Promise((resolve) => blocker.close(resolve)));

  const work = await mkdtemp(path.join(tmpdir(), 'devswarm-bind-'));
  t.after(() => rm(work, { recursive: true, force: true }));

  const { port } = blocker.address();
  const child = spawn(process.execPath, [path.join(root, 'src/server.js')], {
    cwd: work,
    env: { PATH: process.env.PATH, PORT: String(port), NODE_ENV: 'test' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const closed = once(child, 'close');
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await closed.catch(() => {});
  });

  const [code] = await once(child, 'close', { signal: AbortSignal.timeout(8000) });
  assert.equal(code, 1, `Unexpected exit. stdout: ${stdout}\nstderr: ${stderr}`);
  assert.ok(stderr.includes(`Cannot listen on 127.0.0.1:${port}`), stderr);
  assert.match(stderr, /EADDRINUSE.*choose a different PORT/i);
  assert.doesNotMatch(stdout, /DevSwarm on http/);
});

test('fresh checkout starts without secrets and serves read-only API and UI', { timeout: 15000 }, async (t) => {
  const work = await mkdtemp(path.join(tmpdir(), 'devswarm-test-'));
  await mkdir(path.join(work, 'ui'));
  for (const file of ['index.html', 'app.html']) {
    await copyFile(path.join(root, 'ui', file), path.join(work, 'ui', file));
  }
  const queries = [];
  const clickhouse = createHttpServer(async (req, res) => {
    let sql = '';
    for await (const chunk of req) sql += chunk;
    queries.push(sql);
    const row = {};
    if (sql.includes('AS tokens')) Object.assign(row, { tokens: '1234', llm_calls: '6' });
    if (sql.includes('AS models')) row.models = '4';
    if (sql.includes('AS generations')) Object.assign(row, { generations: '2', catches: '1', regens: '0' });
    res.end(JSON.stringify({ data: [row] }));
  });
  clickhouse.listen(0, '127.0.0.1');
  await once(clickhouse, 'listening');
  t.after(() => new Promise((resolve) => clickhouse.close(resolve)));

  const port = await unusedPort();
  // A clean allowlist prevents a developer's real tokens and telemetry endpoints
  // from entering a test process. The temp cwd cannot load their .env either.
  const child = spawn(process.execPath, [path.join(root, 'src/server.js')], {
    cwd: work,
    env: {
      PATH: process.env.PATH, PORT: String(port), NODE_ENV: 'test',
      CLICKHOUSE_HTTP_URL: `http://127.0.0.1:${clickhouse.address().port}`
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let logs = '';
  child.stdout.on('data', (data) => { logs += data; });
  child.stderr.on('data', (data) => { logs += data; });
  child.on('error', (err) => { logs += err.message; });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill('SIGKILL');
      await exited;
    }
  });
  t.after(() => rm(work, { recursive: true, force: true }));
  const base = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let attempt = 0; attempt < 80; attempt++) {
    try {
      const res = await fetch(`${base}/api/models`, { signal: AbortSignal.timeout(200) });
      if (res.ok) { ready = true; break; }
    } catch { /* wait for startup */ }
    if (child.exitCode !== null) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.ok(ready, `Server did not start: ${logs}`);
  assert.match(logs, new RegExp(`DevSwarm on http://127\\.0\\.0\\.1:${port}`));

  await t.test('health check works without credentials', async () => {
    const response = await fetch(`${base}/api/health`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: 'ok' });
  });

  await t.test('stats uses one LLM query per refresh and caches the complete response', async () => {
    const expected = {
      tokens: 1234, llm_calls: 6, models: 4, generations: 2, catches: 1, regens: 0,
      signoz_url: 'http://localhost:8080'
    };
    for (let i = 0; i < 2; i++) {
      const response = await fetch(`${base}/api/stats`);
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), expected);
    }
    assert.equal(queries.length, 2);
    const llm = queries.find((sql) => sql.includes("name LIKE 'llm.%'"));
    assert.match(llm, /count\(\) AS llm_calls/);
    assert.ok(llm.includes("uniqExact(attributes_string['gen_ai.request.model']) AS models"));
  });

  const models = await (await fetch(`${base}/api/models`)).json();
  assert.deepEqual(Object.keys(models.roles).sort(), ['backend', 'critic', 'doctor', 'frontend', 'planner']);
  assert.deepEqual(models.promoted, {});
  assert.equal((await (await fetch(`${base}/api/config`)).json()).exporting, false);
  assert.deepEqual(await (await fetch(`${base}/api/generations`)).json(), { apps: [] });
  assert.deepEqual(await (await fetch(`${base}/api/apps`)).json(), { running: [] });

  for (const route of ['/', '/app']) {
    const res = await fetch(`${base}${route}`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/html/);
    assert.match(await res.text(), /DevSwarm/i);
  }
  const invalid = await fetch(`${base}/api/generate`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
  });
  assert.equal(invalid.status, 400);
  assert.match((await invalid.json()).error, /prompt/);
  assert.equal((await fetch(`${base}/api/unknown`)).status, 404);
  await t.test('malformed JSON returns 400', async () => {
    const res = await fetch(`${base}/api/generate`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"prompt": '
    });
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error: 'invalid JSON body' });
  });
  await t.test('oversized JSON returns 413', async () => {
    const res = await fetch(`${base}/api/generate`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: 'x'.repeat(200_000) })
    });
    assert.equal(res.status, 413);
    assert.deepEqual(await res.json(), { error: 'request body too large' });
  });
});

test('generation history survives a disappearing artifact folder', { timeout: 15000 }, async (t) => {
  const work = await mkdtemp(path.join(tmpdir(), 'devswarm-history-'));
  t.after(() => rm(work, { recursive: true, force: true }));
  const generated = path.join(work, 'generated');
  for (const id of ['healthy', 'legacy', 'corrupt', 'disappears', 'unreadable', 'invalid-shape']) {
    await mkdir(path.join(generated, id), { recursive: true });
  }
  await writeFile(path.join(generated, 'healthy', 'review.json'),
    JSON.stringify({ verdict: 'pass', catches: [], regenerations: 0 }));
  await writeFile(path.join(generated, 'healthy', 'plan.json'), '{}');
  await writeFile(path.join(generated, 'corrupt', 'review.json'), '{');
  await writeFile(path.join(generated, 'invalid-shape', 'review.json'),
    JSON.stringify({ refinements: {}, catches: 'not an array' }));
  // Arrange the actual stat/readdir race deterministically, rather than relying
  // on scheduling or permission bits (which behave differently as root).
  const preload = path.join(work, 'disappear.mjs');
  await writeFile(preload, `
    import fs from 'node:fs/promises';
    import { syncBuiltinESMExports } from 'node:module';
    import path from 'node:path';
    const original = fs.stat;
    fs.stat = async (file, ...args) => {
      if (String(file) === path.resolve('generated/disappears/review.json')) {
        await fs.rm(path.dirname(file), { recursive: true, force: true });
      }
      if ([path.resolve('generated/unreadable'), path.resolve('generated/unreadable/review.json')].includes(String(file))) {
        throw Object.assign(new Error('synthetic denied stat'), { code: 'EACCES' });
      }
      return original(file, ...args);
    };
    syncBuiltinESMExports();
  `);
  const port = await unusedPort();
  const child = spawn(process.execPath, ['--import', preload, path.join(root, 'src/server.js')], {
    cwd: work,
    env: { PATH: process.env.PATH, PORT: String(port), NODE_ENV: 'test' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let logs = '';
  child.stdout.on('data', (chunk) => { logs += chunk; });
  child.stderr.on('data', (chunk) => { logs += chunk; });
  const closed = once(child, 'close');
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await closed.catch(() => {});
  });
  const base = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let attempt = 0; attempt < 80; attempt++) {
    try {
      const response = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(200) });
      if (response.ok) { ready = true; break; }
    } catch { /* wait for startup */ }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.ok(ready, logs);
  const response = await fetch(`${base}/api/generations`);
  assert.equal(response.status, 200, await response.clone().text());
  const { apps } = await response.json();
  assert.deepEqual(apps.map(({ id }) => id).sort(), ['corrupt', 'healthy', 'invalid-shape', 'legacy']);
  assert.equal(apps.find(({ id }) => id === 'healthy').verdict, 'pass');
  assert.equal(apps.find(({ id }) => id === 'healthy').refinable, true);
  for (const id of ['legacy', 'corrupt', 'invalid-shape']) {
    const app = apps.find((item) => item.id === id);
    assert.equal(app.verdict, null);
    assert.equal(app.refinable, false);
    assert.equal(app.refinements, 0);
    assert.equal(app.catches, null);
  }
  assert.ok(apps.every((app, index) => !index || apps[index - 1].at >= app.at));
});

test('generation history current review follows the displayed attempt', { timeout: 15000 }, async (t) => {
  const work = await mkdtemp(path.join(tmpdir(), 'devswarm-current-review-'));
  t.after(() => rm(work, { recursive: true, force: true }));
  const issue = { target: 'frontend', severity: 'minor', description: 'Synthetic catch' };
  const build = { verdict: 'fail', catches: [issue, issue], regenerations: 2 };
  const records = {
    'initial': build,
    'refined-pass': { ...build, refinements: [
      { verdict: 'fail', catches: [issue] },
      { verdict: 'pass', catches: [], change_summary: 'Synthetic change' }
    ] },
    'refined-fail': { verdict: 'pass', catches: [], regenerations: 0, refinements: [
      { verdict: 'fail', catches: [issue, issue, issue] }
    ] },
    'missing-latest': { ...build, refinements: [{ catches: 'unknown' }] },
    'missing-catches': { ...build, refinements: [{ verdict: 'pass' }] },
    'invalid-regens': { ...build, regenerations: '<synthetic>' },
    'negative-regens': { ...build, regenerations: -1 },
    'fractional-regens': { ...build, regenerations: 1.5 },
    'unsafe-regens': { ...build, regenerations: Number.MAX_SAFE_INTEGER + 1 },
    'legacy': null
  };
  for (const [id, review] of Object.entries(records)) {
    const dir = path.join(work, 'generated', id);
    await mkdir(dir, { recursive: true });
    if (review) await writeFile(path.join(dir, 'review.json'), JSON.stringify(review));
  }
  const port = await unusedPort();
  const child = spawn(process.execPath, [path.join(root, 'src/server.js')], {
    cwd: work,
    env: { PATH: process.env.PATH, PORT: String(port), NODE_ENV: 'test' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let logs = '';
  child.stdout.on('data', chunk => { logs += chunk; });
  child.stderr.on('data', chunk => { logs += chunk; });
  const closed = once(child, 'close');
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await closed.catch(() => {});
  });
  const base = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let attempt = 0; attempt < 80; attempt++) {
    try {
      const response = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(200) });
      if (response.ok) { ready = true; break; }
    } catch { /* wait for startup */ }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.ok(ready, logs);
  const response = await fetch(`${base}/api/generations`);
  assert.equal(response.status, 200);
  const { apps } = await response.json();
  const byId = Object.fromEntries(apps.map(app => [app.id, app]));
  const expected = {
    'initial': { source: 'generation', verdict: 'fail', catches: 2 },
    'refined-pass': { source: 'refinement', verdict: 'pass', catches: 0 },
    'refined-fail': { source: 'refinement', verdict: 'fail', catches: 3 },
    'missing-latest': { source: 'refinement', verdict: null, catches: null },
    'missing-catches': { source: 'refinement', verdict: 'pass', catches: null },
    'invalid-regens': { source: 'generation', verdict: 'fail', catches: 2 },
    'negative-regens': { source: 'generation', verdict: 'fail', catches: 2 },
    'fractional-regens': { source: 'generation', verdict: 'fail', catches: 2 },
    'unsafe-regens': { source: 'generation', verdict: 'fail', catches: 2 },
    'legacy': { source: null, verdict: null, catches: null }
  };
  for (const [id, current] of Object.entries(expected)) {
    assert.deepEqual(byId[id].current_review, current, id);
  }
  // The original generation fields remain compatible, not a fabricated lifetime total.
  assert.equal(byId['refined-pass'].catches, 2);
  assert.equal(byId['refined-pass'].regenerations, 2);
  assert.equal(byId['refined-pass'].verdict, 'pass');
  assert.equal(byId['refined-pass'].build_regenerations, 2);
  assert.equal(byId['refined-pass'].refinements, 2);
  assert.equal(byId['refined-pass'].last_change, 'Synthetic change');
  assert.equal(byId['refined-fail'].catches, 0);
  assert.equal(byId['refined-fail'].build_regenerations, 0);
  assert.equal(byId['missing-latest'].verdict, 'fail'); // legacy fallback only
  for (const id of ['invalid-regens', 'negative-regens', 'fractional-regens', 'unsafe-regens']) {
    assert.equal(byId[id].build_regenerations, null, id);
  }
  assert.equal(byId['legacy'].build_regenerations, null);
});
