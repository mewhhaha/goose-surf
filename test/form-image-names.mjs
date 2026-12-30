// What a form has by a name: its controls, or else its images, by a look at the
// page after a change and by lists after many lookups. KS_HOST names a native host;
// COMPARE_CHROMIUM a browser to compare with; without either the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

const {chromium} = createRequire(process.env.KITESURF_TEST_DEPS ? process.env.KITESURF_TEST_DEPS + '/' : new URL('../examples/', import.meta.url))('playwright-core');
const native = process.env.KS_HOST, reference = process.env.COMPARE_CHROMIUM;
const host = reference ? null : spawn(native || process.execPath, [...(native ? [] : [fileURLToPath(new URL('../host/ks-serve.mjs', import.meta.url))]), '--port', '0'], {stdio: ['ignore', 'pipe', 'inherit']});
try {
  const browser = reference ? await chromium.launch({executablePath: reference}) : await chromium.connectOverCDP(/ws:\S+/.exec(String((await once(host.stdout, 'data'))[0]))[0]);
  const page = await browser.newPage();
  await page.setContent('<!doctype html><body>');

  assert.deepEqual(await page.evaluate(() => {
    const out = [], show = v => v === undefined ? '-' : v === null ? 'null' : v.title || 'list';
    document.body.innerHTML = '<form title=f id=f><img title=a name=x><img title=b id=y><input type=image title=c name=z></form><img title=d name=w><input title=e name=v form=f>';
    const f = document.forms[0], look = () => out.push(['x', 'y', 'z', 'w', 'v'].map(k => show(f[k])).join(' ') + ' ' + show(f.elements.x === undefined ? null : f.elements.x));
    look();
    f.append(Object.assign(document.createElement('input'), {title: 'g', name: 'x'})); look();
    f.elements.x.remove(); look();
    f.append(document.querySelector('[title=d]')); look();
    document.querySelector('[title=e]').setAttribute('form', 'none'); look();
    // An SVG image and one in another form are not the form's.
    f.innerHTML = '<svg><image title=s name=x /></svg>'; look();
    return out;
  }), ['a b - - e null', 'g b - - e g', 'a b - - e null', 'a b - d e null', 'a b - d - null', '- - - - - null']);

  assert.equal(await page.evaluate(reference => {
    let seed = 11;
    const rnd = n => (seed = (seed * 48271) % 2147483647) % n, pick = a => a[rnd(a.length)];
    const loose = document.createElement('div'), s = document.createElement('div').attachShadow({mode: 'open'}), top = document.createElement('div'), all = [];
    document.body.replaceChildren(top, s.host);
    const names = ['p', 'q', 'r', 's', ''], kinds = ['form', 'img', 'img', 'input', 'div', 'output', 'object'];
    for (let i = 0; i < 42; i++) { const e = document.createElement(kinds[i % 7]); e.title = 't' + i; all.push(e); pick([top, s, loose]).append(e); }
    const forms = all.filter(e => e.localName === 'form'), past = new Map(forms.map(f => [f, new Map()]));
    for (let round = 0; round < 2500; round++) {
      const e = pick(all), what = rnd(8);
      if (what < 2) { const to = pick([top, s, loose, ...all.filter(x => /form|div/.test(x.localName))]); if (!e.contains(to)) { if (rnd(2)) to.append(e); else to.prepend(e); } }
      else if (what < 4) { if (rnd(4)) e.setAttribute('name', pick(names)); else e.removeAttribute('name'); }
      else if (what === 4) { if (rnd(3)) e.id = pick(names); else e.removeAttribute('id'); }
      else if (what === 5 && !/form|img/.test(e.localName)) { if (rnd(3)) e.setAttribute('form', pick(names)); else e.removeAttribute('form'); }
      else if (what === 6 && e.localName === 'input') e.type = pick(['text', 'image', 'radio']);
      else if (what === 7 && !rnd(4)) e.remove();
      const f = pick(forms), k = pick(names.slice(0, 4)), root = f.getRootNode();
      const fits = c => c.id === k || c.getAttribute('name') === k, owner = c => c.localName === 'img' ? c.closest('form') : c.form;
      const near = [...root.querySelectorAll('*')].filter(c => fits(c) && owner(c) === f);
      const controls = near.filter(c => /input|output|object/.test(c.localName) && c.type !== 'image'), images = near.filter(c => c.localName === 'img');
      const want = controls.length ? controls : images, before = past.get(f).get(k);
      const kept = !want.length && before && owner(before) === f;
      if (kept) want.push(before);
      // Chromium forgets what was elsewhere in between.
      if (kept && reference) continue;
      if (want.length === 1) past.get(f).set(k, want[0]); else if (!want.length) past.get(f).delete(k);
      // The first answers come from a look at the page, later ones from lists.
      for (let i = 0; i < 12; i++) {
        const got = f[k];
        if (want.length > 1 ? !(got instanceof RadioNodeList) || controls.length && got.length !== want.length : got !== want[0]) return `round ${round}, lookup ${i}: ${k} for ${want.map(c => c.title)}`;
        // Chromium's elements have some images too.
        if (reference) continue;
        const own = f.elements[k];
        if (controls.length > 1 ? own.length !== controls.length : own !== controls[0]) return `round ${round}, lookup ${i}: elements ${k} for ${controls.map(c => c.title)}`;
      }
    }
    return 'ok';
  }, !!reference), 'ok');

  // This took a minute when every lookup after a change made the lists anew.
  const took = await Promise.race([page.evaluate(() => {
    const f = document.createElement('form'), start = performance.now();
    document.body.replaceChildren(f);
    for (let i = 0; i < 6000; i++) {
      const m = document.createElement(i % 2 ? 'img' : 'input');
      m.name = 'n' + i; f.append(m);
      if (f[m.name] !== m) return -1;
    }
    return performance.now() - start;
  }), new Promise(r => setTimeout(r, 15000, Infinity))]);
  assert(took >= 0 && took < 15000, `6,000 named elements took ${took} ms`);
  console.log(`form image names: ok, 6,000 named elements took ${took.toFixed()} ms`);
  if (reference) await browser.close();
} finally { host?.kill('SIGKILL'); }
process.exit();
