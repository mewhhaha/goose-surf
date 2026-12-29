// The same loop before and after a frame is removed, as Vitest does after every test file. ms, median of 5.
//   node retired.mjs [goose|chromium]
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../../../../', import.meta.url));
const { chromium } = createRequire(root + 'test/launchers/package.json')('@playwright/test');
const bins = { goose: process.env.KS_HOST || root + 'out/ks-serve', chromium: process.env.CHROMIUM || '/opt/pw-browsers/chromium' };
for (const kind of process.argv[2] ? [process.argv[2]] : ['goose', 'chromium']) {
  const browser = await chromium.launch({ executablePath: bins[kind] }), page = await browser.newPage();
  await page.setContent('<!doctype html><main></main>');
  const got = await page.evaluate(async () => {
    const work = () => { const t = performance.now(); let s = 0; for (let k = 0; k < 40; k++) { const o = { a: k, b: 1 }; for (let i = 0; i < 5000; i++) s = (s + o.a * i + o.b) % 9973; } return performance.now() - t; };
    const med = a => a.sort((x, y) => x - y)[a.length >> 1];
    const frame = () => new Promise(done => { const f = document.createElement('iframe'); f.onload = () => done(f); f.srcdoc = '<!doctype html><p>test</p>'; document.body.append(f); });
    for (let i = 0; i < 20; i++) work();
    const before = [], task = [], later = [];
    for (let i = 0; i < 5; i++) before.push(work());
    for (let i = 0; i < 5; i++) {
      const f = await frame();
      f.remove();
      task.push(work());                                   // in the same task
      await new Promise(r => setTimeout(r, 0)); await frame();
      later.push(work());                                  // in the next frame's load
      await new Promise(r => setTimeout(r, 300));
    }
    // How long does it last while the page is busy with short tasks?
    const f = await frame(); f.remove(); const t = performance.now(); let slow = 0;
    for (let i = 0; i < 100; i++) { await new Promise(r => setTimeout(r, 0)); if (work() > 2 * med(before)) slow = performance.now() - t; }
    return { before: med(before), task: med(task), later: med(later), slowFor: slow };
  });
  console.log(kind.padEnd(9), Object.entries(got).map(([k, v]) => `${k} ${v.toFixed(2)}`).join('  '));
  await browser.close();
}
