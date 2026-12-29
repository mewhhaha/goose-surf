// Radio groups that scripts and clicks change: which one is checked, what is
// heard of it, and that checking one of many doesn't go through all of them.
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
  await page.setContent('<!doctype html><body></body>');
  const log = await page.evaluate(() => {
    document.body.innerHTML = `<form id=f><input type=radio name=g id=a><input type=radio name=g id=b checked><input type=radio name=h id=c>
      <input type=checkbox name=g id=box checked><input type=radio id=bare1><input type=radio id=bare2></form>
      <input type=radio name=g id=d form=f><input type=radio name=g id=e required><input type=radio name=g id=other>`;
    const [f, a, b, c, d, e, box, other, bare1, bare2] = ['f', 'a', 'b', 'c', 'd', 'e', 'box', 'other', 'bare1', 'bare2'].map(id => document.getElementById(id));
    const log = [], heard = [], all = [...document.querySelectorAll('input')], apart = document.createElement('form');
    for (const name of ['click', 'input', 'change']) document.addEventListener(name, event => heard.push(`${name} ${event.target.id} ${event.target.checked}`));
    const see = what => log.push(`${what}: ${all.filter(x => x.checked).map(x => x.id).join(' ')}; ${all.filter(x => x.matches(':invalid')).map(x => x.id).join(' ')}; ${heard.splice(0).join(', ')}`);
    const steps = {
      'as parsed': () => {},
      'one checked by script': () => { a.checked = true; },
      'the one of the form from outside': () => { d.checked = true; },
      'one that belongs to no form': () => { e.checked = true; },
      'its neighbour': () => { other.checked = true; },
      'none': () => { other.checked = false; },
      'nameless ones': () => { bare1.checked = true; bare2.checked = true; },
      'a click': () => { b.click(); },
      'a click on the checked one': () => { b.click(); },
      'a click that is cancelled': () => { a.addEventListener('click', event => { heard.push(`then ${a.checked} ${b.checked}`); event.preventDefault(); }, {once: true}); a.click(); },
      'a nameless click that is cancelled': () => { bare1.checked = false; bare1.addEventListener('click', event => event.preventDefault(), {once: true}); bare1.click(); },
      'another name': () => { c.checked = true; c.name = 'g'; },
      'a checkbox becomes a radio button': () => { box.type = 'radio'; },
      'the form is reset': () => { f.reset(); },
      'one leaves the form': () => { d.checked = true; d.removeAttribute('form'); },
      'and comes back': () => { b.checked = true; d.setAttribute('form', 'f'); },
      'two in a form apart': () => { apart.append(a, b); a.checked = true; b.checked = true; },
      'back in the document': () => { c.checked = true; f.append(a, b); },
      'one checked while it is nowhere': () => { c.remove(); c.checked = true; },
      'and put in': () => { f.append(c); },
    };
    for (const [what, step] of Object.entries(steps)) { step(); see(what); }
    return log;
  });
  if (process.env.SHOW) console.log(log.map(line => `    ${JSON.stringify(line)},`).join('\n'));
  assert.deepEqual(log, [
    "as parsed: b box; e other; ",
    "one checked by script: a box; e other; ",
    "the one of the form from outside: box d; e other; ",
    "one that belongs to no form: box d e; ; ",
    "its neighbour: box d other; ; ",
    "none: box d; e other; ",
    "nameless ones: box bare1 bare2 d; e other; ",
    "a click: b box bare1 bare2; e other; click b true, input b true, change b true",
    "a click on the checked one: b box bare1 bare2; e other; click b true",
    "a click that is cancelled: b box bare1 bare2; e other; then true false, click a true",
    "a nameless click that is cancelled: b box bare2; e other; click bare1 true",
    "another name: c box bare2; e other; ",
    "a checkbox becomes a radio button: box bare2; e other; ",
    "the form is reset: box; e other; ",
    "one leaves the form: d; ; ",
    "and comes back: d; e other; ",
    "two in a form apart: b d; e other; ",
    "back in the document: b; e other; ",
    "one checked while it is nowhere: b c; e other; ",
    "and put in: c; e other; ",
  ]);

  // Every one of a large group checked in turn, next to as many in small groups.
  // The best of three, so that a pause elsewhere doesn't count.
  const [one, many] = await page.evaluate(() => [2000, 5].map(size => {
    document.body.innerHTML = `<form>${Array.from({length: 2000}, (_, i) => `<input type=radio name=g${Math.floor(i / size)}>`).join('')}</form>`;
    const all = [...document.querySelectorAll('input')];
    let best = Infinity;
    for (let i = 0; i < 3; i++) {
      const from = performance.now();
      for (const radio of all) radio.checked = true;
      best = Math.min(best, performance.now() - from);
    }
    return best;
  }));
  console.log(`2000 in one group take ${one.toFixed(1)} ms, in groups of five ${many.toFixed(1)}`);
  assert.ok(one < 30 * Math.max(many, 5), `2000 radio buttons take ${one} ms in one group, ${many} ms in groups of five`);
  console.log('ok radio groups');
} finally {
  host.kill();
  await Promise.race([exited, delay(2000)]);
  if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
}
process.exit();
