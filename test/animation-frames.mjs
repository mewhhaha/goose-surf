// A running animation makes observers look once a frame, not as often as the
// engine can, and what a script changes is still reported at once.
// KS_HOST names a native host; without it the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const native = process.env.KS_HOST;
const host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
  {stdio: ['ignore', 'pipe', 'inherit']});
const exited = once(host, 'exit');
// The timer wakes the page, as something does on most pages.
const moving = `<!doctype html><style>@keyframes grow{from{width:50px}to{width:150px}}
  div{height:20px;animation:grow 1s linear infinite alternate}</style><div id=a></div>
  <script>var looks = 0; new ResizeObserver(() => { looks++; }).observe(a); setInterval(() => {}, 50);</script>`;
const embed = html => `<iframe srcdoc="${html.replaceAll('"', '&quot;')}"></iframe>`;
try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage();
  // How often each document is told of a new size in a second.
  const count = async () => {
    await page.waitForTimeout(200);
    return page.evaluate(async () => {
      const all = frames.length ? [window, frames[0]] : [window], start = performance.now();
      for (const w of all) w.looks = 0;
      await new Promise(done => setTimeout(done, 1000));
      return all.map(w => w.looks * 1000 / (performance.now() - start));
    });
  };
  for (const [name, html, documents] of [['one document', moving, 1], ['a document and its frame', moving + embed(moving), 2]]) {
    await page.setContent(html);
    const rates = await count();
    assert.equal(rates.length, documents, name);
    // About 60 is right. Without a pace there are several hundred.
    for (const rate of rates) assert.ok(rate > 5 && rate < 90, `${name}: ${rates.map(Math.round)} looks a second`);
  }

  // A timer of 8 ms comes after the report of what changed before it, wherever
  // between two frames of the animation that was.
  await page.setContent(moving + '<p id=b style="width:50px">');
  const {sizes, sights} = await page.evaluate(async () => {
    const wait = ms => new Promise(done => setTimeout(done, ms));
    let told = 0, sizes = 0, sights = 0;
    new ResizeObserver(() => { told++; }).observe(b);
    await wait(100);
    for (let i = 0; i < 20; i++) {
      await wait(20 + i % 16);
      told = 0;
      b.style.width = 60 + i + 'px';
      await wait(8);
      if (told) sizes++;
      await wait(i % 7);
      const seen = new IntersectionObserver(() => { sights++; seen.disconnect(); });
      seen.observe(b);
      await wait(8);
      seen.disconnect();
    }
    return {sizes, sights};
  });
  assert.ok(sizes >= 16, `${sizes} of 20 sizes were told at once`);
  assert.ok(sights >= 16, `${sights} of 20 new observers were told at once`);
  console.log('ok animation frames');
} finally {
  host.kill();
  await Promise.race([exited, delay(2000)]);
  if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
}
process.exit();
