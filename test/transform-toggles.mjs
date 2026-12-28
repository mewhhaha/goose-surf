// A transform that comes or goes moves boxes without a new layout of the page.
// The result has to be what a full layout gives, also where a transform
// decides more than a place. KS_HOST names a native host; without it the
// Node host runs.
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

// #t is what gets the transform.
const cases = {
  'plain row': '<p>one</p><p id=t>two</p><p>three</p>',
  '::before to place': '<style>#t::before { content: "b"; position: absolute; right: 0; bottom: 0 }</style><p id=t></p>',
  '::after that is fixed': '<style>#t::after { content: "a"; position: fixed; left: 50%; top: 50% }</style><p id=t>text</p>',
  'absolute box in it': '<div id=t>text<b style="position:absolute;right:0;bottom:0">b</b></div>',
  'fixed box in a positioned one': '<div id=t style="position:relative">text<b style="position:fixed;right:0;bottom:0">b</b></div>',
  'block in an inline box': '<p>text <span id=t>more<div>block</div>end</span></p>',
  'columns with a spanner': '<div style="columns:2"><div id=t>a<h2 style="column-span:all">b</h2>c</div><p>d<p>e</div>',
  'as wide as the page': '<p id=t style="width:100vw">wide</p>',
  'last on a long page': '<div style="height:900px"></div><p id=t>last</p>',
  'text that sticks out': '<p id=t style="width:20px;white-space:nowrap">a long line of text that goes on and on and on and on and on and on and on and on and on and on and on and on and on</p>',
  'in a scroller': '<div style="overflow:auto;width:200px;height:50px"><p id=t>text</p></div>',
  'in a table with paint containment': '<div style="display:table;contain:paint">x<p id=t>text</p></div>',
  'above what comes after it': '<p id=t style="background:red">one</p><p style="margin-top:-30px;background:blue">two</p>',
  'from right to left': '<body dir=rtl><p id=t>text</p>',
};
const transforms = ['translate(6px, 4px)', 'translate(900px, 700px)', 'translate(-30px, -8px)', 'rotate(20deg)', 'scale(1.5)', 'rotateY(40deg)'];

try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage({viewport: {width: 600, height: 400}});
  const wrong = [];
  for (const [name, html] of Object.entries(cases)) {
    await page.setContent('<!doctype html>' + html);
    wrong.push(...await page.evaluate(([name, transforms]) => {
      const t = document.getElementById('t'), root = document.documentElement;
      const slot = document.createElement('div');
      slot.attachShadow({mode: 'open'}).innerHTML = '<div class=in><slot></slot></div>';
      slot.innerHTML = 'text<b style="position:absolute;right:0;bottom:0">b</b>';
      document.body.append(slot);
      const inner = slot.shadowRoot.firstChild;
      const state = () => [root, ...document.body.querySelectorAll('*'), inner].map(e => {
        const r = e.getBoundingClientRect();
        return [e.id || e.localName, r.x, r.y, r.width, r.height, e.scrollWidth, e.scrollHeight, e.offsetLeft, e.offsetTop, e.getClientRects().length]
          .map(v => typeof v === 'number' ? Math.round(v * 100) / 100 : v).join(' ');
      }).concat(Array.from({length: 60}, (_, i) => {
        const hit = document.elementFromPoint(i % 10 * 60 + 5, Math.floor(i / 10) * 20 + 5);
        return `hit ${i} ${hit?.id || hit?.localName}`;
      }));
      const laidOut = () => {
        const i = document.createElement('i');
        i.style.display = 'none';
        document.body.append(i);
        root.offsetWidth;
        i.remove();
        return state();
      };
      const wrong = [];
      const check = what => {
        const now = state(), full = laidOut();
        const at = now.findIndex((v, i) => v !== full[i]);
        if (at >= 0) wrong.push(`${name}, ${what}: ${now[at]}, after a layout ${full[at]}`);
      };
      state();
      for (const e of [t, inner]) for (const transform of transforms) {
        e.style.transform = transform;
        check(transform);
        e.style.transform = '';
        check(`${transform} removed`);
        const a = e.animate([{transform}, {transform: 'none'}], 1000);
        a.pause();
        check(`${transform} animated`);
        a.cancel();
        check(`${transform} cancelled`);
      }
      return wrong;
    }, [name, transforms]));
  }
  assert.deepEqual(wrong, []);

  // What is painted, too.
  for (const name of ['plain row', 'above what comes after it', '::before to place']) {
    await page.setContent('<!doctype html>' + cases[name]);
    await page.screenshot();
    for (const transform of ['translate(6px, 4px)', '', 'rotate(20deg)', '']) {
      await page.evaluate(v => { document.getElementById('t').style.transform = v; }, transform);
      const now = await page.screenshot();
      await page.evaluate(() => { document.body.append(document.createElement('i')); });
      assert.ok(now.equals(await page.screenshot()), `${name} is painted differently with "${transform}"`);
    }
  }

  // Each row is measured and then starts to move, as lists do that animate a
  // new order. A layout for each row would take many times longer.
  const time = async (count, from) => {
    let best = Infinity;
    for (let i = 0; i < 3; i++) best = Math.min(best, await page.evaluate(([count, from]) => {
      document.body.innerHTML = `<div style="transform:${from}">row <b>text</b></div>`.repeat(count);
      document.body.offsetWidth;
      const rows = [...document.body.children].slice(0, 60), start = performance.now();
      for (const e of rows) { e.getBoundingClientRect(); e.style.transform = 'translate(0, 9px)'; }
      rows[0].getBoundingClientRect();
      return performance.now() - start;
    }, [count, from]));
    return best;
  };
  await page.setContent('<!doctype html><body>');
  const again = await time(1500, 'translate(0, 1px)'), first = await time(1500, 'none');
  console.log(`60 of 1500 rows moved: ${again.toFixed(1)} ms with an earlier transform, ${first.toFixed(1)} ms without`);
  assert.ok(first < 5 * Math.max(again, 2), `the first transform takes ${first} ms, the next one ${again} ms`);
  console.log('ok transform toggles');
} finally {
  host.kill();
  await Promise.race([exited, delay(2000)]);
  if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
}
process.exit();
