#!/usr/bin/env node
// Real packages from npm that stay open and keep changing: time and memory at checkpoints.
//   npm i --prefix DIR esbuild react@18 react-dom@18 react-router-dom@6 vue@3 codemirror @codemirror/view @codemirror/lang-javascript \
//     ag-grid-community@31 chart.js@4 @shoelace-style/shoelace quill tabulator-tables
//   PACKAGES=DIR node tools/perf/findings/longrun/apps.mjs APP [--n 1000] [--steps 5] [--chromium] [--engine out/ks-serve]
// Each step prints ms per action, the slowest action, and MiB (PSS) of the page process and the browser process.
import { spawn } from 'node:child_process'; import { createServer } from 'node:http'; import { createRequire } from 'node:module';
import { readFileSync, readdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url'; import { parseArgs } from 'node:util';
const here = dirname(fileURLToPath(import.meta.url)), root = resolve(here, '../../../..');
const { values: opt, positionals: [name] } = parseArgs({ allowPositionals: true, options: { n: { type: 'string', default: '1000' }, steps: { type: 'string', default: '5' }, chromium: { type: 'boolean' }, engine: { type: 'string', default: join(root, 'out/ks-serve') }, query: { type: 'string', default: '' }, expr: { type: 'string' }, html: { type: 'string' } } });
const packages = resolve(process.env.PACKAGES ?? '.'), { chromium } = createRequire(join(root, 'examples/package.json'))('playwright-core');
const files = readdirSync(join(here, 'apps')), file = files.find(f => f.split('.')[0] === name);
if (!file) { console.log(files.map(f => f.split('.')[0]).join('\n')); process.exit(2); }
const { buildSync } = createRequire(join(packages, 'package.json'))('esbuild');
const out = buildSync({ entryPoints: [join(here, 'apps', file)], bundle: true, write: false, format: 'iife', minify: true, nodePaths: [join(packages, 'node_modules')], outdir: '/x', define: { 'process.env.NODE_ENV': '"production"', __VUE_OPTIONS_API__: 'true', __VUE_PROD_DEVTOOLS__: 'false', __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: 'false' }, loader: { '.woff2': 'dataurl', '.svg': 'dataurl' }, logLevel: 'error' }).outputFiles;
const js = out.find(f => f.path.endsWith('.js')).text, css = out.find(f => f.path.endsWith('.css'))?.text ?? '';
// --html FILE writes the page as one file, for the other tools (they repeat window.perfAction).
if (opt.html) { writeFileSync(opt.html, `<!doctype html><meta charset=utf-8><title>${name}</title><style>${css}</style><div id=app></div><script>${js.replaceAll('</script', '<\\/script')}</script><script>window.perfAction = i => act(i + 1)</script>`); process.exit(); }
const server = createServer((q, r) => { const js_ = q.url.startsWith('/app.js'); r.setHeader('content-type', js_ ? 'text/javascript' : 'text/html; charset=utf-8'); r.end(js_ ? js : `<!doctype html><meta charset=utf-8><title>${name}</title><style>${css}</style><div id=app></div><script src=/app.js></script>`); });
await new Promise(r => server.listen(0, r));
const profile = opt.chromium && mkdtempSync(join(tmpdir(), 'apps-'));
const child = opt.chromium ? spawn(process.env.CHROMIUM ?? '/opt/pw-browsers/chromium', ['--headless', '--no-sandbox', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] })
  : spawn(resolve(opt.engine), ['--port', '0'], { cwd: resolve(dirname(opt.engine), '..'), stdio: ['ignore', 'pipe', 'inherit'] });
const ws = await new Promise(ok => { let s = ''; (opt.chromium ? child.stderr : child.stdout).on('data', d => { s += d; const m = /(ws:\/\/\S+)/.exec(s); if (m) ok(m[1]); }); });
const read = f => { try { return readFileSync(f, 'utf8'); } catch { return ''; } };
const below = pid => { const o = []; let ts = []; try { ts = readdirSync(`/proc/${pid}/task`); } catch {} for (const t of ts) for (const c of read(`/proc/${pid}/task/${t}/children`).trim().split(/\s+/).filter(Boolean)) o.push(+c, ...below(+c)); return o; };
const pss = pid => (+(/^Pss:\s+(\d+)/m.exec(read(`/proc/${pid}/smaps_rollup`))?.[1] ?? 0)) / 1024;
const memory = () => { const kids = below(child.pid).filter(p => !opt.chromium || /--type=renderer/.test(read(`/proc/${p}/cmdline`))); return `page ${Math.max(0, ...kids.map(pss)).toFixed(1).padStart(7)}  browser ${pss(child.pid).toFixed(1).padStart(6)}`; };
try {
  const browser = await chromium.connectOverCDP(ws), page = await browser.contexts()[0].newPage(); page.setDefaultTimeout(120000);
  page.on('pageerror', e => console.log('page error: ' + String(e.message).split('\n')[0]));
  let t = performance.now(); await page.goto(`http://127.0.0.1:${server.address().port}/?${opt.query}`); await page.evaluate(() => window.ready); console.log(`load ${(performance.now() - t).toFixed(0)} ms`.padEnd(44), memory());
  const n = +opt.n, steps = +opt.steps;
  for (let k = 0; k < steps; k++) {
    const a = Math.round(n * k / steps), b = Math.round(n * (k + 1) / steps);
    const [ms, worst, over] = await page.evaluate(async ([a, b]) => { const all = []; for (let i = a; i < b; i++) { const t = performance.now(); await act(i); all.push(performance.now() - t); } return [all.reduce((x, y) => x + y) / all.length, Math.max(...all), all.filter(x => x > 50).length]; }, [a + 1, b + 1]);
    console.log(`${String(b).padStart(6)}  ${ms.toFixed(2).padStart(7)} ms  worst ${worst.toFixed(0).padStart(4)}  >50: ${over}`.padEnd(44), memory());
  }
  if (opt.expr) console.log(await page.evaluate(opt.expr));
} catch (e) { console.log('FAILED ' + String(e.message).split('\n')[0]); process.exitCode = 1; }
finally { child.kill(); server.closeAllConnections(); server.close(); await new Promise(r => setTimeout(r, 300)); if (profile) try { rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch {} process.exit(); }
