// Times comp0 (a React component library and its docs site) in Goose Surf and Chromium.
// COMP0=/path/to/comp0 CHROMIUM=/path/to/chrome-headless-shell node tools/bench-comp0.mjs pages|tests [goose|baseline|chromium|stock|stock-paired]
// `stock-paired` adds the build that BASE_HOST, BASE_ENGINE and BASE_ASSETS name to the one in KS_*.
// COMP0 needs its dependencies installed (`pnpm install`) and, for `pages`, the docs built (`pnpm build`).
//
// `pages` opens five component pages from the production docs build. Each visit uses a new
// context, so nothing comes from a cache. The order of the browsers rotates and trial 0 is a
// discarded warmup.
//   load      navigation start to the load event
//   hydrate   navigation start until React has hydrated every example
//   axe       inject axe-core and check the first example
//   interact  open the Select, choose an option and read the new value (select page only)
// `tests` runs comp0's browser Vitest project once per browser and counts the results.
// Prints one JSON line per browser.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { comp0Playwright, startChromium, startSurf } from './comp0-browser.mjs';

const env = process.env;
const [task, target = 'stock'] = process.argv.slice(2);
const targets = {stock:['goose', 'chromium'], 'stock-paired':['baseline', 'goose', 'chromium'],
                 goose:['goose'], baseline:['baseline'], chromium:['chromium']};
assert(['pages', 'tests'].includes(task) && Object.hasOwn(targets, target));
assert(env.COMP0, 'Set COMP0 to a comp0 checkout.');
const root = env.COMP0 = resolve(env.COMP0);
env.KS_HOST = resolve(env.KS_HOST ?? 'out/ks-serve');
env.KS_ENGINE = resolve(env.KS_ENGINE ?? 'out/ks-engine');
env.KS_ASSETS = resolve(env.KS_ASSETS ?? 'out/assets');
const first = Number(env.ORDER ?? 0) % targets[target].length;
const kinds = [...targets[target].slice(first), ...targets[target].slice(0, first)];
if (kinds.includes('baseline')) for (const name of ['BASE_HOST', 'BASE_ENGINE', 'BASE_ASSETS']) {
  assert(env[name], `Set ${name}.`);
  env[name] = resolve(env[name]);
}
assert(!kinds.includes('chromium') || env.CHROMIUM, 'Set CHROMIUM to the chrome-headless-shell executable.');
const runs = Number(env.RUNS ?? 3);
const slugs = (env.PAGES ?? 'select combobox calendar bar-chart accordion').split(' ');

async function stopGroup(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  process.kill(-child.pid, 'SIGTERM');
  if (await Promise.race([exited, delay(5000, 'late')]) === 'late') process.kill(-child.pid, 'SIGKILL');
  await exited;
}

async function startDocs(port) {
  // A group of its own, because the preview starts a worker runtime.
  const docs = spawn(process.execPath, [join(root, 'apps/docs/node_modules/vite/bin/vite.js'), 'preview',
    '--host', '127.0.0.1', '--port', String(port), '--strictPort'],
    {cwd:join(root, 'apps/docs'), stdio:['ignore', 'ignore', 'inherit'], detached:true});
  process.once('exit', () => { try { process.kill(-docs.pid, 'SIGKILL'); } catch {} });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 300; i++) {
    assert(docs.exitCode === null, 'The docs preview stopped.');
    try {
      const reply = await fetch(`${url}/components/select`);
      await reply.arrayBuffer();
      if (reply.ok) return {docs, url};
    } catch {}
    await delay(100);
  }
  await stopGroup(docs);
  throw Error('The docs preview did not answer.');
}

function hydrated() {
  const examples = document.querySelectorAll('section.docs-example');
  if (!examples.length) return false;
  for (const example of examples) {
    const child = example.firstElementChild;
    if (!child || example.querySelector('.docs-skeleton')) return false;
    if (example.textContent.includes('Loading example')) return false;
    if (!Object.keys(child).some(key => key.startsWith('__reactFiber$'))) return false;
  }
  return true;
}

async function visit(browser, url, slug, axe) {
  const context = await browser.newContext({viewport:{width:1280, height:900}});
  try {
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(String(e).slice(0, 200)));
    const start = performance.now();
    await page.goto(`${url}/components/${slug}`, {waitUntil:'load'});
    const loaded = performance.now();
    await page.waitForFunction(hydrated, null, {polling:10, timeout:30000});
    const ready = performance.now();
    await page.addScriptTag({content:axe.source});
    const added = performance.now();
    const check = await page.evaluate(async () => {
      const start = performance.now();
      const result = await axe.run(document.querySelector('section.docs-example'), {rules:{region:{enabled:false}}});
      return {ms:performance.now() - start, passes:result.passes.length, violations:result.violations.length};
    });
    const checked = performance.now();
    const row = {load:loaded - start, hydrate:ready - start, axe:checked - ready,
                 axeInject:added - ready, axeInPage:check.ms,
                 passes:check.passes, violations:check.violations, errors:errors.length};
    if (slug === 'select') {
      const begin = performance.now();
      const example = page.locator('section.docs-example').first();
      await example.getByRole('button', {name:'Size Medium', exact:true}).click();
      await page.getByRole('option', {name:'Large', exact:true}).click();
      const text = await example.getByRole('button').textContent();
      row.interact = performance.now() - begin;
      assert(text.includes('Large'), 'The Select shows ' + text);
    }
    if (errors.length && env.VERBOSE) console.error(slug, errors);
    return row;
  } finally { await context.close(); }
}

async function pages() {
  const axe = createRequire(join(root, 'package.json'))('axe-core');
  const chromium = comp0Playwright(root);
  const {docs, url} = await startDocs(Number(env.COMP0_PORT ?? 9317));
  const lanes = [];
  try {
    for (const kind of kinds) {
      const lane = kind === 'chromium' ? {browser:await startChromium(chromium)} : await startSurf(chromium, kind);
      lanes.push({kind, data:Object.fromEntries(slugs.map(s => [s, []])), ...lane});
    }
    for (let i = 0; i <= runs; i++) for (const [n, slug] of slugs.entries()) for (let j = 0; j < lanes.length; j++) {
      const lane = lanes[(i + n + j) % lanes.length];
      const row = await visit(lane.browser, url, slug, axe);
      if (i) lane.data[slug].push(row);
    }
    for (const {kind, data, browser} of lanes) {
      console.log(JSON.stringify({kind, workload:'pages', runs, version:browser.version(), data}));
    }
  } finally {
    for (const lane of lanes) {
      await lane.browser.close();
      lane.stop?.();
    }
    await stopGroup(docs);
  }
}

async function tests(kind) {
  const dir = await mkdtemp(join(tmpdir(), 'bench-comp0-'));
  const file = join(dir, 'report.json');
  const args = [join(root, 'node_modules/vitest/vitest.mjs'), 'run', '--project', 'browser',
                '--reporter=default', '--reporter=json', '--outputFile.json=' + file];
  if (env.TESTS) args.push(...env.TESTS.split(' '));
  const start = performance.now();
  const child = spawn(process.execPath, args, {cwd:root, detached:true, stdio:['ignore', 'pipe', 'pipe'],
    env:{...env, CI:'1', NO_COLOR:'1', BENCH_BROWSER:kind,
         NODE_OPTIONS:`--import=${new URL('comp0-browser.mjs', import.meta.url).href}`}});
  const stopped = () => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} };
  process.once('exit', stopped);
  let text = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { text += data; });
  const limit = setTimeout(stopped, Number(env.LIMIT_MS ?? 900000));
  try {
    await once(child, 'close');
    const total = performance.now() - start;
    if (env.VERBOSE) process.stderr.write(text);
    const report = JSON.parse(await readFile(file, 'utf8').catch(() => { throw Error(text.slice(-4000)); }));
    const results = {};
    for (const suite of report.testResults) {
      const name = relative(root, suite.name);
      if (!suite.assertionResults.length) results[name] = [suite.status, 0];
      for (const test of suite.assertionResults) {
        results[name + ' > ' + test.fullName] = [test.status, Math.round(test.duration ?? 0)];
      }
    }
    const count = status => Object.values(results).filter(r => r[0] === status).length;
    console.log(JSON.stringify({kind, workload:'tests', total, files:report.testResults.length,
      passed:count('passed'), failed:count('failed'), skipped:count('skipped') + count('pending') + count('todo'),
      phases:/^ *Duration +(.*)$/m.exec(text)?.[1], unhandled:/^ *Errors +(.*)$/m.exec(text)?.[1], results}));
  } finally {
    clearTimeout(limit);
    process.off('exit', stopped);
    stopped();
    await rm(dir, {recursive:true, force:true});
  }
}

if (task === 'pages') await pages();
else for (const kind of kinds) await tests(kind);
process.exit();
