// An element with many custom properties of its own looks them up in an index,
// one with few walks its list. Both have to come to the same values, and start
// the same transitions, and many must not cost much more for each than few.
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
  await page.setContent('<!doctype html><style id=sheet></style><body>');

  // Random declarations on three elements in each other. The padding only
  // makes the lists long: nothing refers to it.
  const compare = seed => page.evaluate(seed => {
    let r = seed * 7919 + 13;
    const below = n => { r = r * 1103515245 + 12345 & 0x7fffffff; return Math.floor(r / 0x80000000 * n); };
    const pick = list => list[below(list.length)];
    const names = Array.from({length: 9}, (_, i) => '--v' + i);
    const value = () => pick([
      () => below(30) + pick(['px', 'em', 'rem', 'lh']), () => `var(${pick(names)})`, () => `var(${pick(names)},${below(9)}px)`,
      () => `var(${pick(names)},var(${pick(names)}))`, () => `calc(var(${pick(names)},1px) + 1px)`,
      () => pick(['inherit', 'initial', 'unset', 'revert', 'revert-layer', '', 'red']), () => `var(${pick(names)}) var(--none)`])();
    const list = () => Array.from({length: 1 + below(9)}, () => `${pick(names)}:${value()}${below(9) ? '' : '!important'}`).join(';');
    const rules = Array.from({length: 7}, (_, i) => {
      const rule = pad => `.${'abc'[i % 3]}{${pad}${list()};width:var(${pick(names)},${below(40)}px);font-size:${pick(['var(--v1)', '20px', '1.5em'])}}`;
      const was = r, layer = below(3) ? '' : pick(['one', 'two']);
      const make = pad => { r = was; below(3); if (layer) below(2); return layer ? `@layer ${layer}{${rule(pad)}}` : rule(pad); };
      return [make(''), make(Array.from({length: 30}, (_, k) => `--pad${k}:${k}px;`).join(''))];
    });
    const types = below(2) ? '' : Array.from({length: 2}, () =>
      `@property ${pick(names)}{syntax:"${pick(['<length>', '*', '<length>'])}";inherits:${pick([true, false])};initial-value:3px}`).join('');
    const moves = `@keyframes k{from{--v0:4px;--v2:var(--v3);width:var(--v2)}to{--v0:9px;width:50px}}.b{animation:k 1s linear -.5s paused both}`;
    const extra = '@layer one,two;' + types + (below(3) ? '' : moves) +
      pick(['', '.a,.c{transition:all 9s 900s}', '.a,.c{transition:all 9s 900s allow-discrete}', '.c{transition:--v1 9s 900s allow-discrete,width 9s 900s}']);
    const change = [pick(['.a', '.b', '.c']), pick(names), below(20) + 'px'];
    const seen = which => {
      document.body.innerHTML = '<div class=a><div class=b><p class=c>text</p></div></div>';
      document.getElementById('sheet').textContent = extra + rules.map(x => x[which]).join('');
      const read = () => [...document.querySelectorAll('.a,.b,.c')].map(e => {
        const style = getComputedStyle(e);
        return [...names, 'width', 'font-size'].map(name => style.getPropertyValue(name)).join('|') +
          e.getAnimations().map(a => a.transitionProperty ?? a.animationName).sort();
      });
      const before = read();
      document.querySelector(change[0]).style.setProperty(change[1], change[2]);
      const after = read();
      document.querySelector('.b').classList.toggle('a');
      return [before, after, read()];
    };
    return [seen(0), seen(1)];
  }, seed);
  for (let seed = 0; seed < 300; seed++) {
    const [few, many] = await compare(seed);
    assert.deepEqual(many, few, `seed ${seed}`);
  }

  // A property that gets its type between two styles moves from then on.
  assert.deepEqual(await page.evaluate(() => {
    document.getElementById('sheet').textContent = `p{--late:10px;transition:all 9s 900s;${Array.from({length: 40}, (_, i) => `--x${i}:0;`).join('')}} .on{--late:20px}`;
    document.body.innerHTML = '<p>text</p>';
    const p = document.querySelector('p');
    p.getAnimations();
    CSS.registerProperty({name: '--late', syntax: '<length>', inherits: true, initialValue: '0px'});
    p.className = 'on';
    return p.getAnimations().map(a => a.transitionProperty);
  }), ['--late'], 'a type that comes with the change');

  // Eight times as many variables: eight times the work, or 64 if each looks at
  // all. Below them the elements have no more to do than below few.
  await page.goto('about:blank');
  await page.setContent('<!doctype html><style id=sheet></style><body>');
  const time = (count, what) => page.evaluate(([count, what]) => {
    const list = Array.from({length: count}, (_, i) => `--v${i}:${i}px`).join(';');
    document.getElementById('sheet').textContent = '.row{transition:color 9s 900s}' + (what === 'own' ? '.row' : 'body') + `{${list}}`;
    document.body.innerHTML = '<div class=row>x</div>'.repeat(what === 'own' ? 20 : 1500);
    const row = document.body.lastChild;
    const read = () => { document.getAnimations(); return getComputedStyle(row).getPropertyValue('--change'); };
    read();
    let best = Infinity;
    for (let i = 0; i < 5; i++) {
      document.body.style.setProperty('--change', i);
      const start = performance.now(), value = read();
      best = Math.min(best, performance.now() - start);
      if (value !== String(i)) throw Error(`read ${value} instead of ${i}`);
    }
    return best;
  }, [count, what]);
  for (const [what, most] of [['own', 20], ['inherited', 3]]) {
    const few = await time(400, what), many = await time(3200, what);
    console.log(`${what}: ${few.toFixed(1)} ms with 400 variables, ${many.toFixed(1)} ms with 3200`);
    assert.ok(many < most * Math.max(few, 1), `${what}: ${many} ms with 3200 variables, ${few} ms with 400`);
  }
  console.log('ok many variables');
} finally {
  host.kill();
  await Promise.race([exited, delay(2000)]);
  if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
}
process.exit();
