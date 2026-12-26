import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

test('check validates relative Markdown paths and reports the source line', async t => {
  const cwd = await mkdtemp(path.join(tmpdir(), 'devswarm-links-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const script = fileURLToPath(new URL('../scripts/check.mjs', import.meta.url));
  const run = () => spawnSync(process.execPath, [script], { cwd, encoding: 'utf8' });
  await mkdir(path.join(cwd, 'docs'));
  await writeFile(path.join(cwd, 'Start Here.md'), '# Setup');
  const guide = path.join(cwd, 'docs', 'guide.md');
  await writeFile(guide, [
    '[start](../Start%20Here.md#setup) [local](#intro)',
    '[web](https://example.invalid) [mail](mailto:a@example.invalid)',
    '~~~', '[example](missing.md)', '~~~',
    '[ref]: <../Start Here.md>',
  ].join('\n'));
  const valid = run();
  assert.equal(valid.status, 0, valid.stderr);

  await writeFile(guide, '# Guide\n\n[missing](gone.md#intro)');
  const broken = run();
  assert.equal(broken.status, 1);
  assert.match(broken.stderr, /docs[\\/]guide\.md:3: Broken relative link: gone\.md#intro/);
});
