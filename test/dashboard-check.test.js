import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../scripts/check.mjs', import.meta.url));

async function checkFiles(t, files) {
  const cwd = await mkdtemp(path.join(tmpdir(), 'devswarm-dashboards-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  for (const [name, data] of Object.entries(files)) {
    const file = path.join(cwd, 'observability', name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(data));
  }
  return spawnSync(process.execPath, [script], { cwd, encoding: 'utf8' });
}

test('checks widget IDs per dashboard and leaves other JSON alone', async (t) => {
  const dashboard = { widgets: [{ id: 'gens' }], layout: [{ i: 'gens' }] };
  const result = await checkFiles(t, {
    'dashboards/first.json': dashboard,
    'dashboards/second.json': dashboard,
    'alerts/other.json': { layout: [{ i: 'unrelated' }] },
  });
  assert.equal(result.status, 0, result.stderr);
});

test('reports the dashboard and duplicate widget ID', async (t) => {
  const result = await checkFiles(t, {
    'dashboards/duplicate.json': { widgets: [{ id: 'tokens' }, { id: 'tokens' }] },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /duplicate\.json: .*duplicate widget id.*tokens/i);
});

test('reports the dashboard and missing widget referenced by the layout', async (t) => {
  const result = await checkFiles(t, {
    'dashboards/missing.json': { widgets: [{ id: 'gens' }], layout: [{ i: 'apps' }] },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /missing\.json: .*layout.*missing widget.*apps/i);
});
