// What one JPEG or PNG of the page costs, by viewport, straight over CDP. ms, median of 7.
// Prints the CPU time of each browser process as well.
//   node jpeg.mjs [goose|chromium]
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../../../../', import.meta.url));
const { chromium } = createRequire(root + 'test/launchers/package.json')('@playwright/test');
const bins = { goose: process.env.KS_HOST || root + 'out/ks-serve', chromium: process.env.CHROMIUM || '/opt/pw-browsers/chromium' };
const cpu = () => Object.fromEntries(execSync('ps -eo pid,comm,cputimes,args').toString().split('\n').filter(l => /ks-serve|ks-engine/.test(l) && !/sh -c|node /.test(l)).map(l => { const [pid, comm] = l.trim().split(/\s+/); const f = execSync(`cat /proc/${pid}/stat 2>/dev/null || true`).toString().split(') ')[1]?.split(' ') ?? []; return [comm + ' ' + pid, (+f[11] + +f[12]) * 10]; }));
const html = readFileSync(new URL('orders.html', import.meta.url), 'utf8').replace("new URLSearchParams(location.search).get('rows')", '0');
for (const kind of process.argv[2] ? [process.argv[2]] : ['goose', 'chromium']) {
  const browser = await chromium.launch({ executablePath: bins[kind] });
  for (const [width, height] of [[400, 300], [800, 600], [1280, 720]]) {
    const page = await browser.newPage({ viewport: { width, height } });
    await page.setContent(html);
    const cdp = await page.context().newCDPSession(page), out = [];
    for (const format of ['jpeg', 'png']) {
      const t = [], before = cpu();
      for (let i = 0; i < 8; i++) {
        await page.evaluate(i => { document.body.style.paddingTop = i + 'px'; }, i);
        const s = performance.now();
        await cdp.send('Page.captureScreenshot', { format, ...(format === 'jpeg' && { quality: 90 }) });
        t.push(performance.now() - s);
      }
      const after = cpu();
      out.push(format + ' ' + t.slice(1).sort((a, b) => a - b)[3].toFixed(1) + ' (' + Object.keys(after).map(k => [k.split(' ')[0], after[k] - (before[k] ?? 0)]).filter(x => x[1] > 0).map(x => x.join(' ')).join(', ') + ')');
    }
    console.log(kind.padEnd(9), `${width}x${height}`.padEnd(9), out.join('   '));
    if (kind === 'goose') { // the host's own split of a screencast picture, as tracing asks for it
      const seen = []; cdp.on('Page.screencastFrame', e => { seen.push(e.metadata.captureStages); cdp.send('Page.screencastFrameAck', { sessionId: e.sessionId }).catch(() => {}); });
      await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 90, maxWidth: 800, maxHeight: 800, profileStages: true });
      for (let i = 0; i < 12; i++) { await page.evaluate(i => { document.body.style.paddingTop = 20 + i + 'px'; }, i); await new Promise(r => setTimeout(r, 120)); }
      const mid = k => seen.map(x => x[k]).sort((a, b) => a - b)[seen.length >> 1].toFixed(1);
      console.log(' '.repeat(19), `screencast: ${seen.length} pictures, paint ${mid('paintMs')}, encode ${mid('encodeMs')}, whole ${mid('captureMs')}`);
    }
    await page.close();
  }
  await browser.close();
}
