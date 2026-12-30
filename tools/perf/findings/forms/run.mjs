// Time the phases of driver modules in Goose Surf and Chromium, fresh page per run.
//   node tools/perf/findings/forms/run.mjs [--runs 5] [--goose|--chromium] [--only PHASE] FILE.mjs...
// A driver is also accepted by tools/perf/native/profile.mjs. KS_OUT picks another build (default out),
// CHROMIUM another Chromium. SIZE is passed on to drivers that scale.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
const root = resolve(import.meta.dirname, '../../../..');
const { values: opt, positionals } = parseArgs({ allowPositionals: true, options: {
  runs: { type: 'string', default: '5' }, goose: { type: 'boolean' }, chromium: { type: 'boolean' },
  only: { type: 'string' } } });
const { chromium } = createRequire(join(root, 'examples/package.json'))('playwright-core');
const median = a => a.toSorted((x, y) => x - y)[a.length >> 1];
async function goose() {
  const out = resolve(process.env.KS_OUT ?? join(root, 'out'));
  const host = spawn(join(out, 'ks-serve'), ['--port', '0', '--engine', join(out, 'ks-engine'), '--assets', join(out, 'assets')],
    { stdio: ['ignore', 'pipe', 'ignore'] });
  let text = '';
  const url = await new Promise((done, fail) => {
    host.on('exit', () => fail(new Error('ks-serve did not start')));
    host.stdout.on('data', d => { const m = /ws:\/\/\S+(?=\s)/.exec(text += d); if (m) done(m[0]); });
  });
  const browser = await chromium.connectOverCDP(url);
  return { browser, stop: async () => { await browser.close().catch(() => {}); host.kill('SIGKILL'); } };
}
async function reference() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? '/opt/pw-browsers/chromium' });
  return { browser, stop: () => browser.close() };
}
const both = !opt.goose && !opt.chromium;
for (const file of positionals) {
  const driver = (await import(pathToFileURL(resolve(file)))).default, found = {}, notes = {};
  for (const [name, open] of [['goose', goose], ['chromium', reference]]) {
    if (!both && !opt[name]) continue;
    const { browser, stop } = await open();
    try {
      for (let run = 0; run < Number(opt.runs); run++) {
        const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
        page.setDefaultTimeout(60000);
        page.on('pageerror', e => { if (!run) console.error(name, 'page error:', e.message.slice(0, 300)); });
        const phase = async (step, fn) => {
          const start = performance.now(), result = await fn();
          ((found[step] ??= {})[name] ??= []).push(performance.now() - start);
          if (result !== undefined) (notes[step] ??= {})[name] = JSON.stringify(result);
          return result;
        };
        await driver({ page, browser, phase, run });
        await page.close();
      }
    } catch (e) { console.error(name, basename(file), String(e.message).slice(0, 600)); }
    await stop();
  }
  console.log(basename(file), process.env.SIZE ? 'SIZE=' + process.env.SIZE : '');
  for (const [step, t] of Object.entries(found)) {
    if (opt.only && !step.includes(opt.only)) continue;
    const g = t.goose && median(t.goose), c = t.chromium && median(t.chromium), n = notes[step];
    console.log(`  ${step.padEnd(34)} goose ${g?.toFixed(1).padStart(8) ?? '-'} ms   chromium ${c?.toFixed(1).padStart(8) ?? '-'} ms`
      + (g && c ? `   x${(g / c).toFixed(1)}` : '') + (n ? '   ' + (n.goose === n.chromium ? n.goose : JSON.stringify(n)).slice(0, 160) : ''));
  }
}
process.exit(0);
