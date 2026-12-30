// Ten clicks with Playwright's tracing: none, DOM snapshots, screenshots. ms, median of 5.
//   node trace.mjs [goose|chromium]
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../../../../', import.meta.url));
const { chromium } = createRequire(root + 'test/launchers/package.json')('@playwright/test');
const bins = { goose: process.env.KS_HOST || root + 'out/ks-serve', chromium: process.env.CHROMIUM || '/opt/pw-browsers/chromium' };
const html = readFileSync(new URL('orders.html', import.meta.url), 'utf8').replace('new URLSearchParams(location.search).get(\'rows\')', '0');
for (const kind of process.argv[2] ? [process.argv[2]] : ['goose', 'chromium']) {
  const browser = await chromium.launch({ executablePath: bins[kind] }), out = [];
  for (const options of [null, { snapshots: true }, { screenshots: true }]) {
    const page = await browser.newPage(), tracing = page.context().tracing, t = [];
    await page.setContent(html);
    for (let r = 0; r < 6; r++) {
      if (options) await tracing.start(options);
      const s = performance.now();
      for (let i = 0; i < 10; i++) await page.getByTestId('row-' + i).locator('button').click();
      t.push(performance.now() - s);
      if (options) await tracing.stop();
    }
    out.push((options ? Object.keys(options)[0] : 'none') + ' ' + t.slice(1).sort((a, b) => a - b)[2].toFixed(0));
    await page.close();
  }
  console.log(kind.padEnd(9), out.join('   '));
  await browser.close();
}
