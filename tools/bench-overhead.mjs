// Times what every task in tools/bench-browser.mjs pays before it does any work: the messages
// between Playwright and the browser. Both browsers take turns, in a page of their own.
// CHROMIUM=... KITESURF_TEST_DEPS=... node tools/bench-overhead.mjs
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { startChromium, startSurf } from './comp0-browser.mjs';

const env = process.env;
env.KS_HOST = resolve(env.KS_HOST ?? 'out/ks-serve');
env.KS_ENGINE = resolve(env.KS_ENGINE ?? 'out/ks-engine');
env.KS_ASSETS = resolve(env.KS_ASSETS ?? 'out/assets');
const { chromium } = createRequire(join(env.KITESURF_TEST_DEPS, 'package.json'))('playwright-core');
const runs = Number(env.RUNS ?? 20);
const list = Array.from({length:400}, (_, i) => 'label ' + i);
const steps = {
  'evaluate, first in a page': page => page.evaluate(() => 1),
  'evaluate': page => page.evaluate(() => 1),
  'evaluate with 400 strings each way': page => page.evaluate(x => x, list),
  'setContent, tiny document': page => page.setContent('<!doctype html><main></main>'),
  'setContent and evaluate': async page => { await page.setContent('<!doctype html><main></main>'); await page.evaluate(() => 1); },
  'screenshot, first': page => page.screenshot({type:'png'}),
  'screenshot, unchanged': page => page.screenshot({type:'png'}),
  'screenshot after a small change': async page => {
    await page.evaluate(() => { document.body.style.background = '#' + (Math.random() * 0xffffff | 0).toString(16).padStart(6, '0'); });
    await page.screenshot({type:'png'});
  },
};
const lanes = [];
for (const kind of ['goose', 'chromium']) {
  const start = kind === 'goose' ? await startSurf(chromium)
    : {browser:await startChromium(chromium, {args:['--remote-debugging-port=0']})};
  lanes.push({kind, ...start, times:Object.fromEntries(Object.keys(steps).map(s => [s, []])), context:start.browser.contexts()[0] ?? await start.browser.newContext()});
}
for (let i = 0; i <= runs; i++) for (let j = 0; j < 2; j++) {
  const lane = lanes[(i + j) % 2];
  const page = await lane.context.newPage();
  await page.setViewportSize({width:1280, height:800});
  for (const [name, step] of Object.entries(steps)) {
    const start = performance.now();
    await step(page);
    if (i) lane.times[name].push(performance.now() - start);
  }
  await page.close();
}
const middle = list => list.toSorted((a, b) => a - b)[list.length >> 1];
for (const name of Object.keys(steps)) {
  const [goose, chrome] = lanes.map(lane => middle(lane.times[name]));
  console.log(`${name.padEnd(36)} Goose Surf ${goose.toFixed(2).padStart(6)} ms   Chromium ${chrome.toFixed(2).padStart(6)} ms   ${(goose / chrome).toFixed(2)}`);
}
for (const lane of lanes) { await lane.browser.close(); lane.stop?.(); }
process.exit();
