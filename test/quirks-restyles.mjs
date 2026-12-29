// A change on a page without a doctype gives the elements it concerns new
// styles, as on other pages, though class and id selectors match in any letter
// case there. What each change leaves is compared with a new style of the whole
// page. KS_HOST names a native host; without it the Node host runs. --chromium
// checks what is expected here.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const reference = process.argv.includes('--chromium');
const native = process.env.KS_HOST;
const host = reference ? null : spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
  {stdio: ['ignore', 'pipe', 'inherit']});
const exited = host && once(host, 'exit');
try {
  const browser = reference ? await chromium.launch({executablePath: process.env.CHROMIUM})
    : await chromium.connectOverCDP(/ws:\S+/.exec(String((await once(host.stdout, 'data'))[0]))[0]);
  const page = await browser.newPage();
  const r = '{color:red}';
  // Name, sheet, page, and steps with the elements (data-n) that are red after each.
  const cases = [
    ['a class above', `.Up .x${r}`, '<div id=t><b data-n=1 class=X></b></div>', [['t.className="uP"', '1'], ['t.className="v"', ''], ['t.className="v UP"', '1'], ['t.className="v Up"', '1']]],
    ['an id above', `#Up .x${r}`, '<div class=t><b data-n=1 class=X></b></div>', [['q(".t").id="uP"', '1'], ['q(".t").id="v"', ''], ['q(".t").id="Up"', '1'], ['q(".t").removeAttribute("id")', '']]],
    ['a class before', `.A + .x, .A ~ .y${r}`, '<b id=t></b><b data-n=1 class=X></b><b data-n=2 class=Y></b>', [['t.className="a"', '1 2'], ['t.className="b"', ''], ['t.className="A"', '1 2']]],
    ['a new one before', `.A + .x${r}`, '<b id=t></b><b data-n=1 class=X></b>', [['t.outerHTML="<b id=t class=a></b>"', '1'], ['t.after(document.createElement("i"))', '']]],
    ['focus', `.In:focus + .x, .Up:focus-within .y${r}`, '<div class=up><input id=t class=in><b data-n=1 class=X></b><b data-n=2 class=Y></b></div>', [['t.focus()', '1 2'], ['t.blur()', '']]],
    ['a class in :has()', `.W:has(.A)${r}`, '<div data-n=1 class=w><b id=t></b></div>', [['t.className="a"', '1'], ['t.className=""', ''], ['t.className="A"', '1'], ['t.remove()', '']]],
    ['an id in :has()', `.W:has(#Q)${r}`, '<div data-n=1 class=w><b class=t></b></div>', [['q(".t").id="q"', '1'], ['q(".t").id="z"', ''], ['q(".t").id="Q"', '1']]],
    ['a new element in :has()', `.W:has(.A)${r}`, '<div id=t data-n=1 class=w></div>', [['t.innerHTML="<i class=a></i>"', '1'], ['t.innerHTML=""', '']]],
    ['siblings in :has()', `.W + .Z:has(~ .A)${r}`, '<i class=w></i><div data-n=1 class=z></div><b id=t></b>', [['t.className="a"', '1'], ['t.className=""', '']]],
    ['focus in :has()', `.W:has(.A:focus)${r}`, '<div data-n=1 class=w><input id=t class=a></div>', [['t.focus()', '1'], ['t.blur()', '']]],
    ['a rule', `.nothing${r}`, '<div class=up><b data-n=1 class=x></b></div>', [['document.styleSheets[0].insertRule(".Up .X{color:red}")', '1'], ['document.styleSheets[0].deleteRule(0)', ''], ['document.head.append(Object.assign(document.createElement("style"), {textContent: ".uP .x{color:red}"}))', '1']]],
    // Tables have the color of body, also where it isn't what they inherit.
    // (Chromium only takes it from an attribute of body.)
    ['a table', `body.on${r}table{border:0}`, '<p style="color:blue"><table data-n=1></table><div style="color:blue"><i><table data-n=2></table></i></div>', [['document.body.className="ON"', '1 2'], ['document.body.className=""', ''], ['document.body.style.color="red"', '1 2']], true],
    ['a table beside body', `head.K ~ body${r}`, '<b></b>', [['const e = document.createElement("table"); e.dataset.n = 1; document.body.before(e)', ''], ['document.head.className="k"', '1'], ['document.head.className=""', ''], ['document.body.style.color="red"', '1']], true],
    ['a table in head', `body:focus-within${r}`, '<input id=t>', [['const e = document.createElement("table"); e.dataset.n = 1; document.head.append(e)', ''], ['t.focus()', '1'], ['t.blur()', '']], true],
  ];
  for (const [name, css, html, steps, own] of cases) {
    if (own && reference) continue;
    await page.setContent(`<style>${css}</style>${html}`);
    for (const [k, [step, wanted]] of steps.entries()) {
      const [now, all] = await page.evaluate(step => {
        const red = () => [...document.querySelectorAll('[data-n]')].filter(e => getComputedStyle(e).color === 'rgb(255, 0, 0)').map(e => e.dataset.n).join(' ');
        const q = s => document.querySelector(s);
        red();
        eval(step);
        const now = red();
        document.documentElement.toggleAttribute('data-all');
        return [now, red()];
      }, step);
      assert.equal(now, wanted, `${name}, step ${k + 1}: ${step}`);
      assert.equal(all, wanted, `${name}, step ${k + 1} with a new style of the whole page`);
    }
  }

  // The pointer, over an element whose class has another case.
  await page.setContent(`<style>.Row:hover .x${r}</style><p class=row><b data-n=1 class=X>text</b></p><p class=none>text</p>`);
  for (const [at, color] of [['.row', 'rgb(255, 0, 0)'], ['.none', 'rgb(0, 0, 0)']]) {
    await page.hover(at);
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('b')).color), color, `the pointer over ${at}`);
  }

  // Changes that concern few or none of 3,000 rows are cheap beside a new style of all.
  const large = await browser.newPage();
  await large.setContent(`<style>.List > .row:first-child{color:red}.row + .row{margin:1px}.on b{color:blue}input:focus + b{color:red}</style>` +
    `<p id=p><input id=t><b>b</b></p><div class=list id=list>${'<div class=row><b>b</b></div>'.repeat(3000)}</div>`);
  // (Each step has a name of its own: a few share their bit in the filter of names in rules.)
  const [all, ...few] = await large.evaluate(() => {
    const p = document.getElementById('p'), t = document.getElementById('t'), list = document.getElementById('list');
    const row = list.children[1500], of = list.lastElementChild;
    const time = f => {
      const times = [];
      for (let k = 0; k < 7; k++) { const start = performance.now(); f(k); getComputedStyle(of).color; times.push(performance.now() - start); }
      return times.sort((a, b) => a - b)[3];
    };
    return [
      time(k => document.documentElement.style.fontSize = `${10 + k}px`),
      time(k => list.setAttribute(`data-a${k}`, k)),
      time(k => row.setAttribute(`data-b${k}`, k)),
      time(k => p.className = `k${k}`),
      time(k => row.className = `row k${k}`),
      time(k => k % 2 ? t.blur() : t.focus()),
    ];
  });
  if (!reference) {
    for (const [k, name] of ['data of the list', 'data of a row', 'a class beside', 'a class of a row', 'the focus'].entries()) {
      assert(few[k] < all / 3, `${name} takes ${few[k].toFixed(2)} ms, the whole page ${all.toFixed(2)}`);
    }
  }
  await browser.close();
  console.log(`ok changes without a doctype (${cases.length} cases): ${few.map(t => t.toFixed(2)).join(' ')} ms, the whole page ${all.toFixed(2)}`);
} finally {
  if (host) { host.kill(); await exited; }
}
