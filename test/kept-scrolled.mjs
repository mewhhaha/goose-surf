// Boxes that didn't change are kept from one layout to the next on a page that is
// scrolled too, and the scroll position holds on to what is in sight just as if
// all of them were made again.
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
  const page = await browser.newPage({viewport: {width: 600, height: 400}});

  // Random rows, some in a box that scrolls, and changes above, in and below
  // what is in sight. A page with a foreignObject keeps no boxes, so it tells what
  // the other has to say. Each step gives where the page and the boxes are
  // scrolled to, and where everything is.
  await page.setContent('<!doctype html>');
  const run = (seed, afresh) => page.evaluate(([seed, afresh]) => {
    let s = seed * 7919 + 13;
    const R = n => { s = (s * 1103515245 + 12345) & 0x7fffffff; return (s >> 8) % n; };
    const words = () => 'some words '.repeat(1 + R(12));
    const row = d => R(3) || d > 2 ? `<div class=r><b>${words()}</b><span>${words()}</span></div>` :
      `<div class=${R(2) ? 'box' : 'list'}>${Array.from({length: 2 + R(4)}, () => row(d + 1)).join('')}</div>`;
    document.body.innerHTML = `<style>*{margin:0}body{font:14px/20px Arial;width:400px}.r{display:flex;gap:9px}.box{height:90px;overflow:auto}.list{display:grid;padding:7px}.none{overflow-anchor:none}</style>
      ${Array.from({length: 12}, () => row(0)).join('')}<div style="height:900px">x${afresh ? '<svg style="position:absolute" width="9" height="9"><foreignObject width="9" height="9"></foreignObject></svg>' : ''}</div>`;
    const all = () => [...document.body.querySelectorAll('.r,.box,.list')], out = [];
    let kept = 0;
    for (let i = 0; i < 30; i++) {
      const rows = all(), e = rows[R(rows.length)], k = R(8), was = scrollY;
      if (k === 0) scrollTo(0, R(500));
      else if (k === 1) { for (const box of document.querySelectorAll('.box')) if (R(2)) box.scrollTop = R(80); }
      else if (k === 2) { e.insertAdjacentHTML('beforebegin', row(1)); }
      else if (k === 3) { if (rows.length > 6) e.remove(); }
      else if (k === 4) e.style.paddingTop = R(30) + 'px';
      else if (k === 5) e.classList.toggle('none');
      else { const b = e.querySelector('b'); if (b) b.textContent = words(); }
      document.body.offsetHeight;
      if (k > 1 && scrollY !== was) kept++;
      out.push(`${seed}.${i} change ${k}: page ${scrollY} ` + all().map(e => `${e.className} ${e.getBoundingClientRect().top.toFixed(1)}/${e.scrollTop}`).join(', '));
    }
    scrollTo(0, 0);
    return [out, kept];
  }, [seed, afresh]);
  let held = 0;
  for (let seed = 1; seed <= 80; seed++) {
    const [got, kept] = await run(seed, false), [want] = await run(seed, true);
    held += kept;
    for (let i = 0; i < want.length; i++) assert.equal(got[i], want[i]);
  }
  assert.ok(held > 40, `the page held on to something ${held} times`);

  // Changes cost no more on a scrolled page.
  const time = top => page.evaluate(top => {
    document.body.innerHTML = '<style>.r{display:flex}</style>' + '<div class=r><b>row</b><span>text</span></div>'.repeat(3000);
    scrollTo(0, top);
    const all = document.querySelectorAll('span');
    let best = Infinity;
    for (let k = 0; k < 5; k++) {
      const start = performance.now();
      for (let i = 0; i < 5; i++) { all[i * 7].textContent = `changed ${k} ${i}`; document.body.offsetHeight; }
      best = Math.min(best, performance.now() - start);
    }
    return best;
  }, top);
  const still = await time(0), scrolled = await time(100);
  console.log(`5 changes: ${still.toFixed(1)} ms, scrolled ${scrolled.toFixed(1)} ms`);
  assert.ok(scrolled < 2.5 * Math.max(still, 2), `changes on a scrolled page take ${scrolled} ms, else ${still} ms`);
  console.log('ok kept scrolled');
} finally {
  host.kill();
  await Promise.race([exited, delay(2000)]);
  if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
}
process.exit();
