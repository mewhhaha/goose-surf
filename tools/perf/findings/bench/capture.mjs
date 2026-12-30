// Time of a screenshot whose PNG is large (noise can't be compressed), and the
// CPU time ks-serve and the page each spend on it. From the project root:
//   node tools/perf/findings/bench/capture.mjs
// KS_OUT is the folder with ks-serve, ks-engine and assets (default out).
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const { chromium } = createRequire(resolve('examples/package.json'))('playwright-core');
const out = resolve(process.env.KS_OUT ?? 'out');
const host = spawn(`${out}/ks-serve`, ['--port', '0', '--engine', `${out}/ks-engine`, '--assets', `${out}/assets`], { stdio: ['ignore', 'pipe', 'inherit'] });
const ws = await new Promise(r => { let s = ''; host.stdout.on('data', d => { const m = (s += d).match(/ws:\/\/\S+/); if (m) r(m[0]); }); });
const browsers = { goose: await chromium.connectOverCDP(ws), chromium: await chromium.launch({ executablePath: process.env.CHROMIUM ?? '/opt/pw-browsers/chromium' }) };
const hostMs = () => Number(readFileSync(`/proc/${host.pid}/schedstat`, 'utf8').split(' ')[0]) / 1e6;
const mid = a => a.sort((x, y) => x - y)[a.length >> 1];
for (const [kind, browser] of Object.entries(browsers)) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  for (const height of [100, 200, 400, 800]) {
    await page.setContent(`<!doctype html><style>body{margin:0}</style><canvas width=1280 height=${height} style="display:block"></canvas>`);
    await page.evaluate(h => {
      const c = document.querySelector('canvas').getContext('2d'), d = c.createImageData(1280, h);
      let x = 1;
      for (let i = 0; i < d.data.length; i++) { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; d.data[i] = i % 4 === 3 ? 255 : x & 255; }
      c.putImageData(d, 0, 0);
    }, height);
    const times = [], cpu = []; let png;
    for (let i = 0; i < 8; i++) {
      const c = hostMs(), t = performance.now();
      png = await page.screenshot();
      if (i) { times.push(performance.now() - t); cpu.push(hostMs() - c); }
    }
    console.log(kind.padEnd(9), `PNG ${(png.length / 1e6).toFixed(2)} MB`, `${mid(times).toFixed(1)} ms`.padStart(9), kind === 'goose' ? `  of it in ks-serve ${mid(cpu).toFixed(1)} ms` : '');
  }
}
await browsers.chromium.close(); host.kill('SIGKILL'); process.exit();
