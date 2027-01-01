// Capture two pinned fixtures, or the cards of a batch, on one Surf host. Only a
// separate human review can supply a verdict. Never replace an attempt or a review.
// usage: run-manual-wpt.mjs MANIFEST.json RECEIPTS [BATCH]
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { buildIds, ROOT } from '../test/manifest.mjs';
import { repack } from './webdriver/pictures.mjs';

const [manifest, receipts, batch] = process.argv.slice(2);
const { WPT_SRC, KITESURF_TEST_DEPS, KS_HOST } = process.env;
assert(WPT_SRC && manifest && receipts, 'Set WPT_SRC and supply MANIFEST.json and a receipt root');
const { chromium } = createRequire(resolve(KITESURF_TEST_DEPS || 'examples') + '/')('playwright-core');
let host = 'node';
if (KS_HOST) {
  assert.equal(resolve(KS_HOST), join(ROOT, 'out/ks-serve'));
  host = 'native';
}
const audit = () => JSON.parse(execFileSync('python3', [
  '-B', '-S', join(ROOT, 'tools/manual_wpt.py'), WPT_SRC, manifest, receipts, ...batch ? ['--batch', batch] : [],
]));
const cards = Object.entries(audit()).filter(([, r]) => r.card.host === host);
assert(batch ? cards.length : cards.length === 2);
const build = buildIds({ hostPath:KS_HOST || null });
assert(build.ksEngineSha256 && build.hostSha256, 'Build the browser before capture');
const resources = new Map();
const sha = data => createHash('sha256').update(data).digest('hex');
const blob = data => createHash('sha1').update('blob ' + data.length + '\0').update(data).digest('hex');
for (const [key, { card }] of cards) {
  assert(!existsSync(join(receipts, key)), 'Use a fresh receipt root for each attempt');
  for (const [path, expected] of Object.entries(card.expectedResponses)) {
    const data = readFileSync(join(WPT_SRC, path));
    assert.equal(sha(data), expected.sha256);
    assert.equal(blob(data), expected.blob);
    resources.set(path, { data, mime:expected.mime });
  }
}
const server = createServer((req, res) => {
  const file = resources.get(req.url);
  if (!file || req.method !== 'GET') return res.writeHead(404).end();
  res.writeHead(200, { 'Content-Type':file.mime, 'Cache-Control':'no-store' });
  res.end(file.data);
});
const viewport = { width:800, height:600 };
// What the page knows of the input to an element. It has to be still, as a wheel scrolls smoothly.
const settled = (page, target) => page.evaluate(async target => {
  const e = document.querySelector(target), read = () => ({ windowScroll:[scrollX,scrollY], state:{ hover:e.matches(':hover'), active:e.matches(':active'),
    focus:document.activeElement === e, scroll:[e.scrollLeft,e.scrollTop] } });
  for (let last = '', same = 0;;) {
    const now = read(), text = JSON.stringify(now);
    if (text === last && ++same === 10) return now;
    if (text !== last) [last, same] = [text, 0];
    await new Promise(requestAnimationFrame);
  }
}, target);
async function act(page, step) {
  const over = step.hover ?? step.press ?? step.release ?? step.over;
  if (over) {
    const { x, y, width, height } = await page.locator(over).first().boundingBox();
    await page.mouse.move(x + width / 2, y + height / 2);
  }
  if (step.press) await page.mouse.down();
  if (step.release) await page.mouse.up();
  if (step.wheel) await page.mouse.wheel(...step.wheel);
  if (step.key) await page.keyboard.press(step.key);
}
async function capture(page, card, origin, folder) {
  await page.setViewportSize(viewport);
  page.setDefaultTimeout(8000);
  const allowed = Object.keys(card.expectedResponses).map(path => origin + path);
  let denied = false;
  await page.route('**/*', route => {
    if (allowed.includes(route.request().url())) return route.continue();
    denied = true;
    return route.abort();
  });
  const responses = {};
  async function observe(url) {
    const response = await page.waitForResponse(url);
    const data = await response.body();
    const path = new URL(response.url()).pathname;
    responses[path] = { status:response.status(), mime:response.headers()['content-type'],
      sha256:sha(data), blob:blob(data) };
  }
  await Promise.all([...allowed.map(observe), page.goto(origin + card.url)]);
  assert.deepEqual(responses, card.expectedResponses);
  assert.equal(await page.evaluate(() => document.contentType), responses[card.url].mime);
  const captures = {};
  for (const name of card.frames) {
    if (name === 'after' && !card.steps) await page.locator('#test-container').evaluate(el => { el.scrollTop = 120; });
    for (const step of card.steps?.[name] ?? []) await act(page, step);
    const input = card.steps && await settled(page, card.target);
    const measured = await page.evaluate(() => {
      const result = { viewport:[innerWidth,innerHeight], windowScroll:[scrollX,scrollY], scale:devicePixelRatio };
      const target = document.querySelector('#test-container');
      if (target) {
        const rect = target.getBoundingClientRect();
        if (rect.left < 0 || rect.top < 0 || rect.right > innerWidth || rect.bottom > innerHeight ||
            !rect.width || !rect.height) throw Error('scroll box outside viewport');
        result.target = '#test-container';
        result.scrollTop = target.scrollTop;
      }
      return result;
    });
    const { scale, ...metrics } = measured;
    assert.equal(scale, 1);
    assert.deepEqual(metrics.viewport, [viewport.width, viewport.height]);
    if (input) Object.assign(metrics, input);
    else assert.deepEqual(metrics.windowScroll, [0,0]);
    if (name === 'before' && !input) assert.equal(metrics.scrollTop, 0);
    if (name === 'after' && !input) assert(metrics.scrollTop >= 99, 'container did not scroll');
    // Packed in one way, so that the same pixels are the same file on both hosts.
    const png = Buffer.from(repack((await page.screenshot({ type:'png', fullPage:false })).toString('base64')), 'base64');
    assert.equal(png.readUInt32BE(16), viewport.width);
    assert.equal(png.readUInt32BE(20), viewport.height);
    writeFileSync(join(folder, name + '.png'), png, { flag:'wx' });
    captures[name] = { ...metrics, sha256:sha(png) };
  }
  assert(!denied, 'unlisted request');
  return { responses, captures };
}

let browser, child;
try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const args = ['--port','0'];
  if (!KS_HOST) args.unshift('host/ks-serve.mjs');
  child = spawn(KS_HOST || process.execPath, args, { cwd:ROOT, stdio:['ignore','pipe','inherit'],
    env:{ ...process.env, KS_FIXTURE_ORIGINS:origin } });
  const lines = createInterface({ input:child.stdout });
  const first = await lines[Symbol.asyncIterator]().next();
  const endpoint = first.value?.match(/ws:\/\/127\.0\.0\.1:\d+\/\S+/)?.[0];
  assert(endpoint, 'missing local Surf endpoint');
  browser = await chromium.connectOverCDP(endpoint);
  mkdirSync(receipts, { recursive:true });
  for (const [key, { card }] of cards) {
    const producer = { ...build, gitTree:card.surf.gitTree };
    assert.equal(producer.gitCommit, card.surf.gitCommit);
    const folder = join(receipts, key);
    mkdirSync(folder);
    let page, attempt;
    try {
      page = await browser.contexts()[0].newPage();
      const evidence = await capture(page, card, origin, folder);
      attempt = { card, execution:'executed', status:'manual-required', verdict:null, producer, ...evidence };
    } catch (error) {
      console.error(key, error);
      attempt = { card, execution:'blocked', reason:'Could not verify responses, viewport or interaction. See runner log.' };
      process.exitCode = 1;
    } finally { await page?.close(); }
    writeFileSync(join(folder, 'attempt.json'), JSON.stringify(attempt, null, 2) + '\n', { flag:'wx' });
  }
  const verified = audit();
  for (const [key] of cards) console.log(key, verified[key].state, verified[key].verdict);
} finally {
  try { await browser?.close(); }
  finally {
    child?.kill();
    server.close();
    server.closeAllConnections();
  }
}
