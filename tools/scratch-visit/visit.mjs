// visit.mjs goose|chromium SLUG RUNS OUT: visits a comp0 docs page and writes down when each step was, by the monotonic clock.
import { spawn } from 'node:child_process'; import { writeFileSync } from 'node:fs'; import { join } from 'node:path'; import { setTimeout as delay } from 'node:timers/promises';
import { comp0Playwright, startChromium, startSurf } from '../comp0-browser.mjs';
const [kind, slug, runs, out] = process.argv.slice(2), root = process.env.COMP0, now = () => Number(process.hrtime.bigint()) / 1e6;
const docs = spawn(process.execPath, [join(root, 'apps/docs/node_modules/vite/bin/vite.js'), 'preview', '--host', '127.0.0.1', '--port', '9317', '--strictPort'], {cwd:join(root, 'apps/docs'), stdio:['ignore', 'ignore', 'inherit'], detached:true});
process.once('exit', () => { try { process.kill(-docs.pid, 'SIGKILL'); } catch {} });
const url = 'http://127.0.0.1:9317/components/' + slug;
for (let i = 0; i < 300; i++) { try { const r = await fetch(url); await r.arrayBuffer(); if (r.ok) break; } catch {} await delay(100); }
const serverOnly = []; for (let i = 0; i < 12; i++) { const a = now(); const r = await fetch(url); const b = now(); const size = (await r.text()).length; serverOnly.push([b - a, now() - b, size]); }
const chromium = comp0Playwright(root), {browser, stop} = kind === 'goose' ? await startSurf(chromium) : {browser:await startChromium(chromium)};
const hydrated = () => { const examples = document.querySelectorAll('section.docs-example'); if (!examples.length) return false; for (const e of examples) { const c = e.firstElementChild; if (!c || e.querySelector('.docs-skeleton') || e.textContent.includes('Loading example') || !Object.keys(c).some(k => k.startsWith('__reactFiber$'))) return false; } return true; };
const visits = []; let trace;
for (let i = 0; i <= +runs; i++) {
  const t = {start:now()}; const context = await browser.newContext({viewport:{width:1280, height:900}}); t.context = now();
  const page = await context.newPage(); t.page = now();
  if (kind === 'chromium' && i === +runs) await browser.startTracing(page, {categories:['devtools.timeline', 'v8', 'v8.compile', 'disabled-by-default-v8.compile', 'blink.user_timing', 'loading', 'toplevel', 'disabled-by-default-devtools.timeline']});
  t.goto = now(); await page.goto(url, {waitUntil:'load'}); t.load = now(); await page.waitForFunction(hydrated, null, {polling:10, timeout:60000}); t.hydrated = now();
  const info = await page.evaluate(() => { const n = performance.getEntriesByType('navigation')[0], r = performance.getEntriesByType('resource'); return {nav:Object.fromEntries(['requestStart', 'responseStart', 'responseEnd', 'domInteractive', 'domContentLoadedEventStart', 'domContentLoadedEventEnd', 'loadEventStart', 'loadEventEnd'].map(k => [k, Math.round(n[k] * 10) / 10])), origin:performance.timeOrigin, resources:r.map(x => [x.name.replace(location.origin, '').slice(-60), x.initiatorType, Math.round(x.startTime * 10) / 10, Math.round(x.responseStart * 10) / 10, Math.round(x.responseEnd * 10) / 10, x.decodedBodySize]), elements:document.querySelectorAll('*').length, paints:performance.getEntriesByType('paint').map(p => [p.name, Math.round(p.startTime)])}; });
  if (kind === 'chromium' && i === +runs) trace = JSON.parse(String(await browser.stopTracing()));
  await context.close(); t.closed = now(); if (i) visits.push({...t, info});
}
writeFileSync(out, JSON.stringify({kind, slug, client:process.pid, serverOnly:serverOnly.slice(2), visits})); if (trace) writeFileSync(out.replace('.json', '-trace.json'), JSON.stringify(trace));
await browser.close(); stop?.(); process.exit();
