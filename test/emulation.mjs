// The settings that a controller gives a browser context: what of them reaches servers, frames
// and later pages, and that they stay in their context.
//   [KS_HOST=out/ks-serve] node test/emulation.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const { chromium } = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const asked = [];
const site = createServer((q, r) => {
  asked.push([q.url, q.headers['accept-language']]);
  r.setHeader('content-type', q.url.endsWith('.js') ? 'text/javascript' : 'text/html');
  r.end(q.url === '/' ? '<iframe src="/frame"></iframe><script src="/one.js"></script>' : '');
});
await new Promise(done => site.listen(0, '127.0.0.1', done));
const at = `http://127.0.0.1:${site.address().port}/`;
const native = process.env.KS_HOST, dir = native && resolve(native, '..');
const host = spawn(native ? resolve(native) : process.execPath, [...(native ? ['--engine', join(dir, 'ks-engine'), '--assets', join(dir, 'assets')] : ['host/ks-serve.mjs']), '--port', '0'], { stdio:['ignore', 'pipe', 'inherit'] });
const exited = new Promise(done => host.once('exit', done));

try {
  let output = '';
  const browser = await chromium.connectOverCDP(await new Promise(done => host.stdout.on('data', data => {
    const match = /ws:\/\/\S+(?=\s)/.exec(output += data);
    if (match) done(match[0]);
  })));
  const german = await browser.newContext({ locale:'de-DE', screen:{ width:800, height:600 } }), plain = await browser.newContext();
  for (const [context, language] of [[german, 'de-DE'], [plain, 'en-US,en;q=0.9'], [german, 'de-DE']]) {
    asked.length = 0;
    const page = await context.newPage();
    await page.goto(at);
    await page.evaluate(() => fetch('/fetched'));
    assert.deepEqual(asked.filter(([url]) => url !== '/favicon.ico').sort(), [['/', language], ['/fetched', language], ['/frame', language], ['/one.js', language]]);
  }
  const sizes = () => [screen.width, screen.height, frames[0].screen.width, screen.availHeight];
  const [first] = german.pages(), [other] = plain.pages();
  assert.deepEqual(await first.evaluate(sizes), [800, 600, 800, 600]);
  assert.deepEqual(await other.evaluate(sizes), [1280, 720, 1280, 720]);

  const languages = async () => {
    const worker = new Worker(URL.createObjectURL(new Blob(['postMessage([navigator.language, ...navigator.languages])'])));
    return [navigator.language, ...navigator.languages, frames[0].navigator.language, ...await new Promise(done => { worker.onmessage = e => done(e.data); })];
  };
  assert.deepEqual(await first.evaluate(languages), Array(5).fill('de-DE'));
  assert.deepEqual(await other.evaluate(languages), Array(5).fill('en-US'));

  const cdp = await plain.newCDPSession(other);
  await assert.rejects(cdp.send('Emulation.setTimezoneOverride', { timezoneId:'Mars/Base' }), /Invalid timezone/);
  await assert.rejects(cdp.send('Emulation.setLocaleOverride', { locale:'not a locale' }), /Invalid locale/);
  await assert.rejects(cdp.send('Emulation.setGeolocationOverride', { latitude:91, longitude:0, accuracy:1 }), /Invalid geolocation/);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width:500, height:400, deviceScaleFactor:1, mobile:false, screenWidth:1000, screenHeight:900 });
  assert.deepEqual(await other.evaluate(sizes), [1000, 900, 1000, 900]);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width:500, height:400, deviceScaleFactor:1, mobile:false });
  assert.deepEqual(await other.evaluate(sizes), [500, 400, 500, 400]);
  await browser.close();
} finally {
  if (host.exitCode === null) { host.kill(); await exited; }
  site.close();
}
