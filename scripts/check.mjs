import { access, readdir, readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const ignored = new Set(['.git', 'node_modules', 'generated', 'vendor', 'coverage', 'playwright-report', 'test-results']);
let checked = 0;
let failed = false;

async function checkLinks(file) {
  const lines = (await readFile(file, 'utf8')).split(/\r?\n/);
  let fence;
  for (const [index, line] of lines.entries()) {
    const marker = line.match(/^ {0,3}(\x60{3,}|~{3,})(.*)$/);
    if (fence) {
      if (marker && marker[1].startsWith(fence) && !marker[2].trim()) fence = null;
      continue;
    }
    if (marker) { fence = marker[1]; continue; }
    const prose = line.replace(/(\x60+).*?\1/g, '');
    // Inline links, images and reference definitions. Only check the file part.
    const links = /(?:\]\(\s*|^ {0,3}\[[^\]]+\]:\s*)(?:<([^>]+)>|((?:[^\s()<>]|\([^()]*\))+))/g;
    for (const match of prose.matchAll(links)) {
      const target = match[1] || match[2];
      const relative = target.split(/[?#]/)[0];
      if (!relative || /^(?:[a-z][a-z0-9+.-]*:|[\\/])/i.test(relative)) continue;
      try {
        const decoded = decodeURIComponent(relative);
        if (/^[\\/]|^[a-z]:/i.test(decoded)) continue;
        await access(path.join(path.dirname(file), decoded));
      } catch {
        failed = true;
        console.error(file + ':' + (index + 1) + ': Broken relative link: ' + target);
      }
    }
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
    } else if (entry.isFile() && /\.md$/i.test(file)) {
      checked++;
      await checkLinks(file);
    } else if (entry.isFile() && file.endsWith('.json')) {
      checked++;
      try { JSON.parse(await readFile(file, 'utf8')); }
      catch (err) { failed = true; console.error(`${file}: ${err.message}`); }
    }
  }
}

await check('.');
console.log(`Checked ${checked} JavaScript, JSON and Markdown files.`);
if (failed) process.exitCode = 1;
