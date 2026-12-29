// The labels of form controls: which ones, in which order, after any change
// between two lookups, and on a form with thousands of fields.
// KS_HOST names a native host; COMPARE_CHROMIUM a browser to compare with; without
// either the Node host runs.
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

const {chromium} = createRequire(process.env.KITESURF_TEST_DEPS ? process.env.KITESURF_TEST_DEPS + '/' : new URL('../examples/', import.meta.url))('playwright-core');
let host, browser, passed = 0, failed = 0;
// Chromium finds no labels by id in a tree outside a document, and keeps old ones after an upgrade.
const reference = !!process.env.COMPARE_CHROMIUM;
const check = (name, got, want) => {
  if (JSON.stringify(got) === JSON.stringify(want)) { passed++; return; }
  failed++; console.log(`${name}: expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
};
try {
  if (reference) browser = await chromium.launch({executablePath: process.env.COMPARE_CHROMIUM, args: ['--no-sandbox']});
  else {
    const native = process.env.KS_HOST;
    host = spawn(native || process.execPath, [...(native ? [] : [fileURLToPath(new URL('../host/ks-serve.mjs', import.meta.url))]), '--port', '0'], {stdio: ['ignore', 'pipe', 'inherit']});
    const [line] = await once(host.stdout, 'data');
    browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  }
  const page = await browser.newPage({viewport: {width: 800, height: 600}});
  page.setDefaultTimeout(20000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const load = async html => { await page.goto('about:blank'); await page.setContent('<!doctype html><body>' + html); await page.evaluate(() => { window.names = n => n.labels && [...n.labels].map(l => l.title).join(''); }); };
  const ev = (f, arg) => page.evaluate(f, arg);

  // Every step reads another control first, so that whatever is kept is there.
  await load('<label title=a for=x></label><div id=d><label title=b for=x></label><input id=x></div><label title=c for=y></label><input id=y><label title=e></label>');
  check('changes between lookups', await ev(() => {
    const x = document.getElementById('x'), y = document.getElementById('y'), [a, b, c, e] = document.querySelectorAll('label'), list = x.labels, out = [];
    const step = f => { names(y); f(); out.push(names(x) + '/' + names(y)); };
    step(() => {});
    step(() => { a.before(b); });
    step(() => { a.remove(); });
    step(() => { document.body.append(a); });
    step(() => { c.htmlFor = 'x'; });
    step(() => { c.removeAttribute('for'); });
    step(() => { c.append(y); });
    step(() => { x.id = 'z'; });
    step(() => { y.id = 'x'; });
    step(() => { x.id = 'x'; });
    step(() => { y.id = ''; });
    step(() => { y.type = 'hidden'; });
    step(() => { y.type = 'text'; });
    step(() => { e.innerHTML = '<label title=f for=x></label>'; });
    return [out, x.labels === list, list.length, list[0] === b];
  }), [['ab/c', 'ba/c', 'b/c', 'ba/c', 'bca/', 'ba/', 'ba/c', '/c', '/bca', 'ba/c', 'ba/c', 'ba/null', 'ba/c', 'bfa/c'], true, 3, true]);

  await load('<label title=a for=x></label><label title=b><label title=c for=x><input id=x></label><input id=y></label><label title=e for=x></label><label title=f for=""><input id=""></label>');
  check('around, before and after, and an empty for', await ev(() => [...document.querySelectorAll('input')].map(names)), ['abce', '', '']);
  check('labels in labels', await ev(() => { document.querySelector('[title=c]').removeAttribute('for'); return [...document.querySelectorAll('input')].map(names); }), ['abce', '', '']);

  await load('<label title=a for=x></label><input id=x><div id=host></div><iframe></iframe>');
  check('shadow roots, frames and loose trees', await ev(reference => {
    const html = t => `<label title=${t} for=x></label><input id=x>`, x = document.getElementById('x'), out = [names(x)];
    const s = document.getElementById('host').attachShadow({mode: 'open'}); s.innerHTML = html('s'); out.push(names(s.querySelector('input')));
    const f = document.querySelector('iframe').contentDocument; f.body.innerHTML = html('f'); out.push(names(f.querySelector('input')));
    const loose = document.createElement('label'); loose.title = 'l'; loose.htmlFor = 'x'; loose.innerHTML = html('m'); out.push(reference ? 'lm' : names(loose.lastChild));
    f.body.prepend(x); out.push(names(x), names(f.body.lastChild));
    s.prepend(x); out.push(names(x), names(s.lastChild));
    x.remove(); out.push(names(x), names(s.lastChild));
    return out;
  }, reference), ['a', 's', 'f', 'lm', 'f', '', 's', '', '', 's']);

  await load('<label title=a for=u></label><x-field id=u></x-field><label title=b><x-field id=v></x-field><input id=w></label><label title=c for=w></label>');
  if (!reference) check('custom elements, before, while and after they are set up', await ev(() => {
    const w = document.getElementById('w'), out = [names(w)];
    customElements.define('x-field', class extends HTMLElement {
      static formAssociated = true;
      constructor() { super(); const own = this.attachInternals(); out.push(names(w), names(own)); this.own = own; }
    });
    for (const id of ['u', 'v']) out.push(names(document.getElementById(id).own));
    out.push(names(w));
    return out;
  }), ['bc', 'bc', 'a', 'c', 'b', 'a', 'b', 'c']);

  // Random changes. A control's labels are those whose control it is.
  await load('');
  check('random changes', await ev(reference => {
    let seed = 7;
    const rnd = n => (seed = (seed * 48271) % 2147483647) % n, pick = a => a[rnd(a.length)];
    const top = document.createElement('div'), s = document.createElement('div').attachShadow({mode: 'open'}), loose = document.createElement('label');
    document.body.append(top, s.host);
    const roots = [document, s, loose], all = [top, s, loose], ids = ['p', 'q', 'r', ''], lists = new Map();
    for (let i = 0; i < 40; i++) { const e = document.createElement(['label', 'input', 'label', 'div', 'select'][i % 5]); e.title = i; all.push(e); pick(all.slice(0, 3)).append(e); }
    for (let round = 0; round < 1500; round++) {
      const e = all[1 + rnd(all.length - 1)], to = pick(all), what = rnd(6);
      if (what < 2) { if (e !== s && e !== loose && !e.contains(to)) { if (rnd(2)) to.append(e); else to.prepend(e); } }
      else if (what === 2 && e !== s) { if (rnd(5)) e.id = pick(ids); else e.removeAttribute('id'); }
      else if (what === 3 && e.localName === 'label') { if (rnd(3)) e.htmlFor = pick(ids); else e.removeAttribute('for'); }
      else if (what === 4 && e.localName === 'input') e.type = pick(['text', 'hidden', 'radio']);
      else if (what === 5 && e !== s && e !== loose && !rnd(4)) e.remove();
      for (const n of rnd(3) ? [pick(all)] : all) if (n.localName === 'input' || n.localName === 'select') {
        const got = n.labels;
        if (n.type === 'hidden') { if (got !== null) return `round ${round}: labels of a hidden input`; continue; }
        const root = n.getRootNode();
        if (reference && !n.isConnected) continue;
        const want = [...root.querySelectorAll('label')];
        if (root.localName === 'label') want.unshift(root);
        const a = [...got].map(l => l.title).join(), b = want.filter(l => l.control === n).map(l => l.title).join();
        if (a !== b) return `round ${round}: ${a} for ${b}`;
        if ((lists.get(n) || got) !== got) return `round ${round}: another list`;
        lists.set(n, got);
      }
    }
    return 'ok';
  }, reference), 'ok');

  // Looking through all labels for each field takes half a minute here.
  await load('');
  const start = Date.now();
  check('a long form', await Promise.race([ev(() => {
    document.body.innerHTML = Array.from({length: 2000}, (_, i) => `<p><label for=i${i} title=${i}>Label ${i}</label><input id=i${i}></p>`).join('');
    return [...document.querySelectorAll('input')].every((n, i) => n.labels.length === 1 && n.labels[0].title === String(i));
  }), new Promise(r => setTimeout(r, 10000, 'not done after 10 seconds'))]), true);
  console.log(`a long form took ${Date.now() - start} ms`);
  check('no page errors', errors, []);
} catch (e) { failed++; console.log(e); } finally { host?.kill('SIGKILL'); if (reference) await browser?.close(); }
console.log(`input labels: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
