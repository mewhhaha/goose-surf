// Several transitions on one element ("color .2s, opacity .2s") allow discrete
// changes only where the list says so, and cost no more than a single one.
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
try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage();

  // Which transitions run after a change, for a list and a class.
  await page.setContent(`<!doctype html><style>
    @property --size { syntax: '<length>'; inherits: true; initial-value: 0px }
    p { color: rgb(0, 0, 0); --free: a }
    .on { color: rgb(200, 0, 0); --free: b; --size: 40px }
    .gone { display: none; --size: 40px }
  </style><body>`);
  const started = (list, name) => page.evaluate(async ([list, name]) => {
    const p = document.createElement('p');
    p.style.transition = list;
    document.body.replaceChildren(p);
    p.offsetWidth;
    await new Promise(requestAnimationFrame);
    p.className = name;
    p.offsetWidth;
    return p.getAnimations().map(a => a.transitionProperty).sort().join();
  }, [list, name]);
  for (const [list, name, wanted] of [
    ['color 9s, --free 9s', 'on', 'color'],
    ['color 9s, --free 9s allow-discrete', 'on', '--free,color'],
    ['--free 9s allow-discrete, color 9s', 'on', '--free,color'],
    ['color 9s, --free 9s ALLOW-DISCRETE, opacity 9s', 'on', '--free,color'],
    ['color 9s allow-discrete, --free 9s', 'on', 'color'],
    ['color 9s, --size 9s', 'on', '--size,color'],
    ['all 9s, opacity 9s', 'on', '--size,color'],
    // What isn't shown any more doesn't move, unless display itself does.
    ['--size 9s, color 9s', 'gone', ''],
    ['--size 9s, display 9s allow-discrete', 'gone', '--size,display'],
    ['display 9s allow-discrete, color 9s', 'gone', 'display'],
    ['display 9s, color 9s', 'gone', ''],
  ]) assert.equal(await started(list, name), wanted, `${list} with .${name}`);

  // The best of three, so that a pause elsewhere doesn't count.
  const time = async (transition, work) => {
    let best = Infinity;
    for (let i = 0; i < 3; i++) best = Math.min(best, await page.evaluate(`(${work})(${JSON.stringify(transition)})`));
    return best;
  };
  const works = {
    'a style read after a change': transition => {
      document.body.innerHTML = '<button>x</button><p id=out></p>' + '<div>row <b>text</b></div>'.repeat(1000);
      document.querySelector('button').style.transition = transition;
      const out = document.getElementById('out');
      out.offsetWidth;
      const start = performance.now();
      for (let i = 0; i < 40; i++) { out.append(document.createElement('i')); getComputedStyle(out).transitionDuration; }
      return performance.now() - start;
    },
    'a change of variables': transition => {
      const root = document.documentElement;
      for (let i = 0; i < 400; i++) root.style.setProperty('--v' + i, i + 'px');
      document.body.innerHTML = '<a>link</a>'.repeat(200);
      for (const a of document.querySelectorAll('a')) a.style.transition = transition;
      getComputedStyle(root).color;
      root.offsetWidth;
      const start = performance.now();
      for (let i = 0; i < 3; i++) { root.style.setProperty('--v0', i + 1 + 'px'); root.offsetWidth; document.getAnimations(); }
      return performance.now() - start;
    },
  };
  for (const [what, work] of Object.entries(works)) {
    const one = await time('color 1s', work), two = await time('color 1s, opacity 1s', work);
    console.log(`${what}: ${one.toFixed(1)} ms with one transition, ${two.toFixed(1)} ms with two`);
    assert.ok(two < 5 * Math.max(one, 2), `${what} takes ${two} ms with two transitions, ${one} ms with one`);
  }
  console.log('ok transition lists');
} finally {
  host.kill();
  await Promise.race([exited, delay(2000)]);
  if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
}
process.exit();
