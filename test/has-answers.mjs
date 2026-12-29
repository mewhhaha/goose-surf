// A change below the subject of a :has() rule restyles something only if :has()
// now gives another answer. What it said before must never be out of date.
// KS_HOST names a native host; without it the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const native = process.env.KS_HOST;
const host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
  {stdio: ['ignore', 'pipe', 'inherit']});
const exited = once(host, 'exit');
try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage();

  // The sheet is read in the first pass over the styles.
  await page.setContent('<!doctype html><style>form:has(.on) b { color: rgb(1, 0, 0) }</style><form><b>x</b><i></i><i></i></form>');
  assert.deepEqual(await page.evaluate(() => {
    const [one, two] = document.querySelectorAll('i'), rows = [];
    for (const e of [one, two, one, two]) { e.classList.toggle('on'); rows.push(getComputedStyle(document.querySelector('b')).color.match(/\d+/)[0]); }
    return rows.join('');
  }), '1110');

  // Changes at random: what the styles say against what matches() says.
  const random = ([rules, names]) => {
    let seed = 11;
    const any = n => (seed = seed * 16807 % 2147483647) % n, pick = list => list[any(list.length)];
    const style = document.head.appendChild(document.createElement('style'));
    style.textContent = `* { ${rules.map((_, i) => `--r${i}: no;`).join(' ')} }\n` + rules.map((r, i) => `${r} { --r${i}: yes }`).join('\n');
    const main = document.body.appendChild(document.createElement('main')), out = [];
    const words = () => names.filter(() => any(3) === 0).join(' ');
    const make = depth => {
      const e = document.createElement(pick(['div', 'p', 'b']));
      e.className = words();
      if (any(6) === 0) e.hidden = true;
      for (let i = depth && any(4); i > 0; i--) e.append(make(depth - 1));
      return e;
    };
    for (let i = 0; i < 6; i++) main.append(make(3));
    for (let step = 0; step < 250; step++) {
      const all = [...main.querySelectorAll('*')], e = pick(all), to = pick(all), what = any(8);
      if (what < 3) e.classList.toggle(pick(names));
      else if (what === 3) e.hidden = !e.hidden;
      else if (what === 4) e.before(make(1));
      else if (what === 5) e.append(make(2));
      else if (what === 6 && all.length > 40) e.remove();
      else if (!e.contains(to)) to.before(e);
      for (const x of main.querySelectorAll('*')) {
        const style = getComputedStyle(x);
        rules.forEach((r, i) => {
          const got = style.getPropertyValue(`--r${i}`).trim() === 'yes';
          if (got !== x.matches(r) && out.length < 5) out.push(`step ${step}: ${r} on ${x.localName}.${x.className}: ${got}`);
        });
      }
    }
    main.remove(); style.remove();
    return out;
  };
  const near = [
    '.x:has(.a)', '.x:has(.a) .y', '.x:has(> .a) > .y', '.x:has(.a.b) *', '.x:has(.a:not(.b)) .y', '.x:has(.a > .b) .y', '.x:has(.a + .b) .y',
    '.x:has(.a ~ .b) + *', '.x:has([hidden]) ~ .y', '.x:not(:has(.a)) .y', '.x:is(.b, :has(.a)) > *', 'div:has(p) b',
    '.x:has(.a):has(.b) .y', '.x:has(.a, .b) .y', '.y .x:has(.a) *', '.x:has(.a) .y:has(.b) *',
  ];
  // Those further out have more to look at: a place among siblings, emptiness,
  // what is beside or around the subject, any element at all.
  for (const more of [[], ['.x:has(.a:first-child) .y', '.x:has(.a:empty) .y'], ['.x:has(+ .a) .y', '.x:has(~ .b) *'], ['.x:has(:is(.a .b)) .y'], [':has(> .a)', '.x:has(:not(.a)) .y']]) {
    const fresh = await browser.newPage();
    await fresh.setContent('<!doctype html><body>');
    assert.deepEqual(await fresh.evaluate(random, [[...near, ...more], ['x', 'y', 'a', 'b']]), []);
    await fresh.close();
  }

  // Layout, not the pass over the styles, asks for the marks of these.
  await page.setContent(`<!doctype html><style>li:has(.on)::marker { color: red; content: "on " } p:has(.on)::first-letter { font-size: 40px }
    q { display: list-item; margin-left: 40px } q:has(.on)::before { content: "a"; display: list-item } q:has(.on)::before::marker { content: "m " }</style>
    <ul><li>one <i></i></li></ul><p>two <i></i></p><q>three <i></i></q>`);
  const off = await page.screenshot();
  const turn = () => page.evaluate(() => { for (const i of document.querySelectorAll('i')) i.classList.toggle('on'); });
  await turn();
  const on = await page.screenshot();
  await page.evaluate(() => document.head.append(document.createElement('style'), Object.assign(document.createElement('style'), {textContent: '.never { color: red }'})));
  assert(on.equals(await page.screenshot()), 'marks and first letters after a change');
  assert(!on.equals(off));
  await turn();
  assert(off.equals(await page.screenshot()), 'marks and first letters after the change back');

  // 50 changes that leave the answer as it is, against passes over the whole page.
  for (const rule of ['form:has(.on) b', 'form:has(+ .on) b', 'form:has(~ p > .on) b', 'form :has(.on) b']) {
    // What was read of a sheet that is gone would still count.
    const fresh = await browser.newPage();
    await fresh.setContent(`<!doctype html><style>${rule} { color: red }</style><body>`);
    const passes = await fresh.evaluate(() => {
      document.body.innerHTML = `<form><b>x</b><i class="on"></i>${'<p><label><input type="checkbox"> a</label></p>'.repeat(4000)}</form>`;
      const b = document.querySelector('b'), rows = document.querySelectorAll('p'), sheet = document.head.appendChild(document.createElement('style'));
      const time = (n, change) => { const start = performance.now(); for (let i = 0; i < n; i++) { change(i); getComputedStyle(b).color; } return performance.now() - start; };
      getComputedStyle(b).color;
      time(2, i => rows[i].classList.toggle('on'));
      const whole = time(5, i => { sheet.textContent = `.never${i} { color: red }`; }) / 5;
      return time(50, i => rows[i].classList.toggle('on')) / whole;
    });
    assert(passes < 20, `50 changes below ${rule} take as long as ${passes.toFixed(1)} passes over the page`);
    console.log(`${rule}: ok, 50 changes take as long as ${passes.toFixed(1)} passes over the page`);
    await fresh.close();
  }
  await browser.close();
} finally {
  host.kill();
  await exited;
}
