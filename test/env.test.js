import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const envModule = new URL('../src/env.js', import.meta.url).href;

function runLoader(t, setup = '', contents) {
  const cwd = mkdtempSync(join(tmpdir(), 'devswarm-env-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  if (contents !== undefined) writeFileSync(join(cwd, '.env'), contents);
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
    ${setup}
    await import(${JSON.stringify(envModule)});
    console.log(process.env.MODE, process.env.FROM_FILE);
  `], { cwd, env: { MODE: 'shell' }, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), contents ? 'shell loaded' : 'shell undefined');
  return result.stderr;
}

test('missing .env is quiet and shell values win over file values', (t) => {
  assert.equal(runLoader(t), '');
  assert.equal(runLoader(t, '', 'MODE=file\nFROM_FILE=loaded\n'), '');
});

test('unexpected .env failures warn without printing the underlying error', (t) => {
  const stderr = runLoader(t, `
    process.loadEnvFile = () => {
      throw Object.assign(new Error('TOKEN=synthetic-secret'), { code: 'EACCES' });
    };
  `);
  assert.match(stderr, /\.env/);
  assert.match(stderr, /permission/i);
  assert.doesNotMatch(stderr, /TOKEN|synthetic-secret/);
});

test('unexpected error details stay private even when the error has no code', (t) => {
  const stderr = runLoader(t, `
    process.loadEnvFile = () => { throw new Error('TOKEN=synthetic-secret'); };
  `);
  assert.match(stderr, /Could not load \.env/);
  assert.doesNotMatch(stderr, /TOKEN|synthetic-secret/);
});
