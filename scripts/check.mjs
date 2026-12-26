import { readdir, readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const ignored = new Set(['.git', 'node_modules', 'generated', 'vendor', 'coverage', 'playwright-report', 'test-results']);
let checked = 0;
let failed = false;

function checkDashboard(dashboard) {
  const ids = new Set();
  for (const { id } of dashboard.widgets ?? []) {
    if (id == null) continue;
    if (ids.has(id)) throw new Error(`Duplicate widget ID "${id}"`);
    ids.add(id);
  }
  for (const { i } of dashboard.layout ?? []) {
    if (!ids.has(i)) throw new Error(`Layout references missing widget "${i}"`);
  }
}

async function check(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!ignored.has(entry.name)) await check(file);
    } else if (entry.isFile() && /\.(?:js|mjs)$/.test(file)) {
      const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
      checked++;
      if (result.error || result.status !== 0) {
        failed = true;
        console.error(`${file}: ${result.error?.message || result.stderr}`);
      }
    } else if (entry.isFile() && file.endsWith('.json')) {
      checked++;
      try {
        const data = JSON.parse(await readFile(file, 'utf8'));
        if (dir === path.join('observability', 'dashboards')) checkDashboard(data);
      } catch (err) {
        failed = true;
        console.error(`${file}: ${err.message}`);
      }
    }
  }
}

await check('.');
console.log(`Checked ${checked} JavaScript and JSON files.`);
if (failed) process.exitCode = 1;
