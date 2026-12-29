// Scrolling a page with positioned boxes, a colour written in the short form
// and a colour next to a closed <details> do not lay the page out. The result
// has to be what a full layout gives, on screen too. KS_HOST names a native
// host; without it the Node host runs.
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

const long = '<p>text</p>'.repeat(40);
const box = 'width:80px;height:30px;background:#8cf;';
const fixedColumns = mode => `<div style="width:1800px;height:1200px">space</div>
  <div style="position:fixed;top:10px;left:15px;columns:2;column-fill:auto;column-gap:5px;width:200px;height:180px;writing-mode:${mode}">
    <div style="background:#5ad;transform:scale(.8)">${'<p>sample</p>'.repeat(9)}</div></div>`;
// #s is scrolled as well as the page.
const scrolled = {
  'absolute': `<b style="position:absolute;top:300px;left:200px;${box}">a</b>${long}`,
  'fixed header with contents': `<div style="position:fixed;top:0;left:0;right:0;background:#fc8"><p>head <i style="position:absolute;right:0;top:0">r</i></div>${long}`,
  'fixed without a place': `<p>one<div style="position:fixed;${box}">f</div>${long}`,
  'fixed that clips and turns': `<div style="position:fixed;top:40px;left:90px;overflow:hidden;border-radius:9px;transform:rotate(9deg);${box}"><u style="display:block;transform:scale(2)">text</u></div>${long}`,
  'transformed fixed columns': fixedColumns('horizontal-tb'),
  'transformed vertical fixed columns': fixedColumns('vertical-rl'),
  'fixed in 3d': `<div style="position:fixed;top:40px;left:90px;perspective:200px;${box}"><u style="display:block;transform:rotateY(40deg)">text</u></div>${long}`,
  'fixed in a fixed one': `<div style="position:fixed;top:30px;left:30px;${box}"><b style="position:fixed;top:120px;left:9px">in</b></div>${long}`,
  'fixed in a transformed parent': `<div style="transform:translate(9px)"><b style="position:fixed;top:50px;left:9px;${box}">f</b></div>${long}`,
  'sticky and absolute': `<div style="position:relative"><h4 style="position:sticky;top:0;background:#fd8">s</h4><b style="position:absolute;top:99px;right:0">a</b>${long}</div>`,
  'anchored': `<b style="anchor-name:--a;margin-left:90px">anchor</b><i style="position:fixed;position-anchor:--a;top:anchor(bottom);left:anchor(left)">f</i>${long}`,
  'anchored with a second try': `<p style="height:80px"><b style="anchor-name:--a">anchor</b><i style="position:absolute;position-anchor:--a;position-area:top;position-try:flip-block;height:60px">f</i>${long}`,
  'scroller with an absolute box': `<div id=s style="position:relative;overflow:auto;height:150px;width:300px">${long}<b style="position:absolute;top:200px;left:50px;${box}">a</b></div>${long}`,
  'scrollers in each other': `<div id=s style="overflow:auto;height:150px"><div style="position:relative;overflow:auto;height:120px">${long}<b style="position:absolute;top:60px">a</b></div>${long}</div><b style="position:fixed;bottom:0">f</b>${long}`,
  'scroller that is fixed': `<div id=s style="position:fixed;top:20px;right:20px;overflow:auto;height:99px;width:120px">${long}</div>${long}`,
  'snap': `<style>html{scroll-snap-type:y mandatory}p{scroll-snap-align:start;height:70px}</style><b style="position:absolute;top:90px;right:0">a</b>${long}`,
  'popover and dialog': `<div popover id=pop>pop</div><dialog id=dia>dialog</dialog>${long}`,
  'columns': `<div style="columns:2;position:relative">${long}<b style="position:absolute;top:90px;left:9px;${box}">a</b></div>${long}${long}`,
  'from right to left': `<html dir=rtl><b style="position:fixed;top:30px;left:30px;${box}">f</b><p style="width:1500px">wide${long}`,
};
// #t gets each of the styles.
const row = '<p>one</p><p id=t>two <a href=#>link</a></p><p>three</p>';
const painted = {
  'plain row': row,
  'inherited parts': `<style>#t *{border-color:inherit;border-style:solid;background:inherit;text-decoration:inherit}</style>${row}`,
  '::before and ::after': `<style>#t::before{content:"b";background:inherit;border:1px solid}#t::after{content:"a";position:absolute;right:0}</style>${row}`,
  'list with outside marks': '<ul><li id=t>one<ul><li>in</ul><li>two</ul>',
  'collapsed table': '<table style="border-collapse:collapse"><tr><td>a<td id=t style="border:2px solid">b<tr><td style="border:1px solid red">c<td>d</table>',
  'row of a collapsed table': '<table style="border-collapse:collapse"><tr id=t style="border:2px solid"><td>a<td>b<tr><td>c<td>d</table>',
  'columns': `<div style="columns:3"><div id=t>${'<p>text</p>'.repeat(9)}</div></div>`,
  'part of a line': '<p>some <span id=t>text that wraps to another line, for it is a long text that goes on and on and on, further than the page is wide</span> end',
  'in a first line': '<style>p::first-line{color:orange}</style><p><span id=t>one<br>two</span></p>',
  'small capitals': '<p id=t style="font-variant:small-caps">Abc <span>Def</span></p>',
  'combined upright text': '<div id=t style="writing-mode:vertical-rl;height:60px">ab <u style="text-combine-upright:all">12</u></div>',
  'groups in a list box': '<select multiple id=t><optgroup label=group><option>one<option>two</select>',
  'a border already': `<style>#t{border:3px solid green}</style>${row}`,
  'closed details': `<details><summary>sum</summary><p>hidden <b style="position:absolute">a</b></details>${row}`,
  'button': '<p><button id=t style="outline:2px solid;line-height:40px">button</button>',
  'text field': '<p><input id=t value=text style="outline:2px solid;line-height:40px">',
  'its summary': '<details><summary id=t>sum</summary><p>hidden</details><details open><summary>two</summary><p>shown</details>',
  'in closed details': `<details>${row}</details><p>after`,
  'details of a group': `<details name=g><summary>one</summary>1</details><details name=g open><summary>two</summary>${row}</details>`,
  'hidden contents': `<div style="content-visibility:hidden">hidden<br>text</div>${row}`,
  'contents that may be skipped': `<div style="content-visibility:auto;contain-intrinsic-size:auto 40px">text</div>${row}`,
};
const styles = ['background:#fd0', 'background-color:#0df', 'background:linear-gradient(red,blue) 3px 4px/20px 9px repeat-x content-box', 'border-color:red', 'border:2px solid blue', 'border:2px dashed red', 'border:7px solid blue', 'border:none',
  'text-decoration:underline', 'text-decoration:wavy overline 5px red', 'color:green', 'color:red;border:2px solid;text-decoration:underline', 'background:currentColor', 'outline:4px solid red', 'font:20px serif;background:#eee'];

try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage({viewport: {width: 500, height: 300}});
  const load = async html => {
    await page.setContent('<!doctype html><style>*{overflow-anchor:none}</style>' + html);
    await page.evaluate(() => {
      const root = document.documentElement;
      window.state = () => [root, ...document.body.querySelectorAll('*')].map(e => {
        const r = e.getBoundingClientRect();
        return [e.id || e.localName, r.x, r.y, r.width, r.height, e.scrollLeft, e.scrollTop, e.scrollWidth, e.scrollHeight, e.offsetLeft, e.offsetTop, e.getClientRects().length]
          .map(v => typeof v === 'number' ? Math.round(v * 100) / 100 : v).join(' ');
      }).concat(Array.from({length: 60}, (_, i) => {
        const hit = document.elementFromPoint(i % 10 * 50 + 5, Math.floor(i / 10) * 50 + 5);
        return `hit ${i} ${hit?.id || hit?.localName}`;
      }));
      window.layOut = () => {
        const i = document.createElement('i');
        i.style.display = 'none';
        document.body.append(i);
        root.offsetWidth;
        i.remove();
        root.offsetWidth;
      };
      document.getElementById('pop')?.showPopover();
      document.getElementById('dia')?.showModal();
    });
    await page.screenshot();
  };
  const wrong = [];
  const check = async what => {
    const now = await page.evaluate(() => state()), shot = await page.screenshot();
    const full = await page.evaluate(() => { layOut(); return state(); });
    const at = now.findIndex((v, i) => v !== full[i]);
    if (at >= 0) wrong.push(`${what}: ${now[at]}, after a layout ${full[at]}`);
    else if (!shot.equals(await page.screenshot())) wrong.push(`${what}: painted differently`);
  };
  for (const [name, html] of Object.entries(scrolled)) {
    await load(html);
    // The first two have no layout between them.
    for (const [x, y, sy] of [[0, 40], [0, 130, 30], [320, 500, 90], [-60, 200, 10], [0, 0, 0], [0, 99999, 99999]]) {
      await page.evaluate(([x, y, sy]) => {
        scrollTo(x, y);
        if (sy !== undefined) document.getElementById('s')?.scrollTo(0, sy);
      }, [x, y, sy]);
      if (y !== 40) await check(`${name}, at ${x} ${y}`);
    }
  }
  for (const [name, html] of Object.entries(painted)) {
    await load(html);
    for (const style of styles) for (const v of [style, '']) {
      await page.evaluate(v => { const t = document.getElementById('t'); t.style.cssText = (t.own ??= t.style.cssText) + ';' + v; }, v);
      await check(`${name}, "${style}"${v ? '' : ' removed'}`);
    }
  }
  assert.deepEqual(wrong, []);

  // The mark of a list item has the new colour too.
  await page.setContent('<!doctype html><style>li{font-size:40px;color:#f00}</style><ul><li id=t></ul>');
  await page.screenshot();
  await page.evaluate(() => { document.getElementById('t').style.color = '#00f'; });
  const blue = await page.screenshot();
  await page.setContent('<!doctype html><style>li{font-size:40px;color:#00f}</style><ul><li id=t></ul>');
  assert.ok(blue.equals(await page.screenshot()), 'the bullet keeps its old colour');

  // On a long page each of these takes a small part of the time of a layout.
  const work = {
    'scrolling past an absolute box': ['<b style="position:absolute">a</b>', i => scrollTo(0, 50 + i)],
    'scrolling under a fixed box': ['<b style="position:fixed">a</b>', i => scrollTo(0, 50 + i)],
    'background': ['<p id=t>t</p>', i => { document.getElementById('t').style.background = i % 2 ? 'red' : 'blue'; }],
    'border': ['<p id=t style="border:1px solid">t</p>', i => { document.getElementById('t').style.border = i % 2 ? '1px solid red' : '1px solid blue'; }],
    'text-decoration': ['<p id=t>t</p>', i => { document.getElementById('t').style.textDecoration = i % 2 ? 'underline' : 'none'; }],
    'colour next to closed details': ['<details><summary>s</summary>d</details><p id=t>t</p>', i => { document.getElementById('t').style.color = i % 2 ? 'red' : 'blue'; }],
  };
  const slow = [];
  for (const [name, [html, step]] of Object.entries(work)) {
    await load(html + '<p>some <b>text</b></p>'.repeat(3000));
    const [step_ms, layout_ms] = await page.evaluate(step => {
      const run = eval(step), root = document.documentElement, best = f => {
        let least = Infinity;
        for (let i = 0; i < 12; i++) { const from = performance.now(); f(i); root.lastChild.getBoundingClientRect(); least = Math.min(least, performance.now() - from); }
        return least;
      };
      root.offsetWidth;
      return [best(run), best(() => layOut())];
    }, `(${step})`);
    console.log(`${name}: ${step_ms.toFixed(2)} ms, a layout ${layout_ms.toFixed(1)} ms`);
    if (step_ms > Math.max(layout_ms / 4, 1)) slow.push(name);
  }
  assert.deepEqual(slow, []);

  // Placing positioned boxes again and again leaves nothing behind.
  await load(scrolled['scroller with an absolute box']);
  const rects = await page.evaluate(() => {
    const s = document.getElementById('s'), n = () => document.querySelector('#s b').getClientRects().length;
    const before = n();
    for (let i = 0; i < 2000; i++) { s.scrollTop = i % 300; s.getBoundingClientRect(); }
    return [before, n()];
  });
  assert.equal(rects[1], rects[0]);
  console.log('ok paint-only changes');
} finally {
  host.kill();
  await Promise.race([exited, delay(2000)]);
  if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
}
process.exit();
