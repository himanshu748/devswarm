import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

// Optional integration test. Start npm start on loopback without credentials,
// then run CHROMIUM_PATH=/path/to/chromium node --test test/saved-project.test.js.
const executablePath = process.env.CHROMIUM_PATH;
const origin = 'http://127.0.0.1:4100';
const apps = [
  { id:'sample-books', at:1700000000000, verdict:'pass', refinements:2, last_change:'Added a reading list', refinable:true,
    current_review:{ source:'refinement', verdict:'pass', catches:0 }, build_regenerations:1 },
  { id:'sample-legacy', at:1600000000000, refinements:0, refinable:false,
    current_review:{ source:null, verdict:null, catches:null }, build_regenerations:null }
];

for (const width of [1440, 390]) {
  test('saved project links and browser navigation at ' + width, { skip:!executablePath }, async t => {
    const browser = await chromium.launch({ executablePath });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport:{ width, height:844 }, reducedMotion:'reduce' });
    page.setDefaultTimeout(10000);
    const unexpected = [];
    page.on('pageerror', error => unexpected.push(error.message));
    let unavailable = false;
    let reads = 0;
    await page.route('**/*', route => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.origin !== origin) return route.abort();
      if (req.method() === 'GET') {
        if (['/app', '/favicon.png', '/studio.svg', '/studio.css'].includes(url.pathname)) return route.continue();
        if (url.pathname === '/api/events') return route.abort();
        if (url.pathname === '/api/config') return route.fulfill({ json:{} });
        if (url.pathname === '/api/generations') {
          reads++;
          return unavailable ? route.fulfill({ status:503 }) : route.fulfill({ json:{ apps } });
        }
        if (url.pathname === '/api/generations/sample-books/plan') {
          return route.fulfill({ json:{ summary:'Synthetic book plan' } });
        }
      }
      unexpected.push(req.method() + ' ' + url.pathname);
      return route.abort();
    });
    const visible = selector => page.waitForSelector(selector);
    const active = () => page.evaluate(() => document.activeElement.id);
    await page.goto(origin + '/app');
    await page.focus('.node.planner button');
    await page.keyboard.press('Enter');
    assert.match(await page.innerText('#explain'), /Planner defines/);
    assert.equal(await page.locator('.plate.planner').evaluate(el => getComputedStyle(el).transitionDuration), '0s');
    await page.focus('a[href="#saved/sample-books"]');
    await page.keyboard.press('Enter');
    await visible('#saved-detail');
    assert.equal(await active(), 'saved-close');
    assert.equal(await page.innerText('#saved-change'), apps[0].last_change);
    assert.equal(await page.innerText('#saved-review'), 'pass');
    assert.equal(await page.getAttribute('#saved-preview', 'href'), '/preview/sample-books/');
    assert.equal(await page.isVisible('#saved-newer'), false);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    await page.click('#saved-older');
    await visible('#saved-newer');
    assert.equal(await page.isVisible('#saved-edit'), false);
    assert.equal(await page.isVisible('#saved-plan'), false);
    assert.equal(await page.innerText('#saved-review'), 'No review');
    await page.goBack();
    await visible('#saved-plan');
    await page.reload();
    await page.click('#saved-plan');
    await visible('#plan-body p');
    await page.keyboard.press('Escape');
    assert.equal(await active(), 'saved-plan');
    await page.click('#saved-edit');
    assert.equal(await active(), 'prompt');
    assert.equal(await page.innerText('#refine-tag'), 'refining sample-books');
    await page.click('#cancel-refine');
    await page.fill('#prompt', 'Unsent draft');
    unavailable = true;
    await page.click('a[href="#saved/sample-books"]');
    await visible('#saved-retry');
    unavailable = false;
    await page.click('#saved-retry');
    await visible('#saved-detail');
    assert.equal(await page.isVisible('#saved-edit'), false);
    await page.keyboard.press('Escape');
    assert.equal(await page.inputValue('#prompt'), 'Unsent draft');
    assert.equal(new URL(page.url()).hash, '');
    await page.goto(origin + '/app#saved/missing');
    await visible('#saved-retry');
    assert.match(await page.innerText('#saved-status'), /not found/);
    assert.equal(await page.isVisible('#saved-preview'), false);
    const beforeDemo = reads;
    await page.goto(origin + '/app?demo=1#saved/sample-books');
    assert.equal(await page.isVisible('#saved'), false);
    assert.equal(reads, beforeDemo);
    assert.deepEqual(unexpected, []);
  });
}
