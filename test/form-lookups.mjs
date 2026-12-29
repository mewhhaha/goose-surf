// What a form and a radio group consist of: by name, by number and for :invalid,
// after any change between two lookups, and on forms with thousands of controls.
// KS_HOST names a native host; COMPARE_CHROMIUM a browser to compare with; without
// either the Node host runs.
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

const {chromium} = createRequire(process.env.KITESURF_TEST_DEPS ? process.env.KITESURF_TEST_DEPS + '/' : new URL('../examples/', import.meta.url))('playwright-core');
let host, browser, passed = 0, failed = 0;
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
  const load = async html => {
    await page.goto('about:blank');
    await page.setContent('<!doctype html><body>' + html);
    await page.evaluate(() => {
      // An element by its title, a list as its titles in brackets.
      window.show = v => v === undefined ? '-' : v === null ? 'null' : v.title || (v.length === undefined ? typeof v : `[${[...v].map(show).join('')}]`);
      window.$ = t => document.querySelector(`[title=${t}]`);
    });
  };
  const ev = (f, arg) => page.evaluate(f, arg);

  // Every step looks first, so that whatever is kept is there.
  await load('<form id=f title=f><input title=a name=x><input title=b id=x name=y><input title=c name=z></form><input title=d name=x form=g><form id=g title=g></form>');
  check('changes between lookups', await ev(() => {
    const [f, g] = document.forms, [a, b, c, d] = ['a', 'b', 'c', 'd'].map($), list = f.elements, out = [];
    const look = () => [show(list), show(list.x), show(f.y), show(g.elements), show(g.elements.namedItem('x'))].join(' ');
    const step = change => { look(); change(); out.push(look()); };
    step(() => {});
    step(() => { a.value = 'v'; b.value = 'w'; });
    step(() => { a.name = 'y'; });
    step(() => { b.id = 'q'; });
    step(() => { b.removeAttribute('name'); });
    step(() => { d.setAttribute('form', 'f'); });
    step(() => { f.id = 'h'; });
    step(() => { g.id = 'f'; });
    step(() => { d.removeAttribute('form'); });
    step(() => { g.append(a); });
    step(() => { c.before(d); });
    step(() => { c.type = 'image'; });
    step(() => { c.type = 'text'; });
    step(() => { c.remove(); });
    step(() => { f.innerHTML = '<select title=s name=x></select><img title=i name=y>'; });
    step(() => { f.remove(); });
    return out;
  }), ['[abc] [ab] b [d] d', '[abc] [ab] b [d] d', '[abc] b [ab] [d] d', '[abc] - [ab] [d] d', '[abc] - a [d] d', '[abcd] d a [] null',
    '[abc] - a [] null', '[abc] - a [d] d', '[abc] - a [] null', '[bc] - - [a] null', '[bdc] d - [a] null', '[bd] d - [a] null', '[bdc] d - [a] null',
    '[bd] d - [a] null', '[s] s i [a] null', '[s] s i [a] null']);

  await load('<form title=f><input title=a name=elements><input title=b name=length><input title=c name=x><input title=d name=x type=radio value=1><input title=e name=x type=radio value=2 checked><input title=g name=0><img title=h name=pic><img title=i name=x></form>');
  check('names of the form\'s own, radio lists and images', await ev(() => {
    const f = $('f'), out = [show(f.elements), show(f.length), show(f.x), f.x.value, show(f[0]), show(f['0']), show(f.pic), show(f.none)], list = f.x;
    list.value = '1'; out.push(list.value, f.x === list, show(list));
    $('c').name = 'was'; out.push(show(list), show(f.was));
    $('c').name = 'now'; out.push(show(f.was), show(f.now));
    $('d').remove(); $('e').remove(); out.push(show(list), show(f.x));
    return out;
  }), ['a', 'b', '[cde]', '2', 'a', 'a', 'h', '-', '1', true, '[cde]', '[de]', 'c', 'c', 'c', '[]', 'i']);

  await load('<table><form title=f id=f><tr><td><input title=a name=x></td></tr></form></table><form title=g><div><input title=b name=x></form><input title=c name=x></div><input title=d name=x form=f>');
  check('forms that the parser takes apart', await ev(() => {
    const [f, g] = document.forms, out = [show(f.x), show(g.elements)];
    $('c').remove(); $('b').parentNode.append($('a')); out.push(show(f.elements), show(g.elements));
    return out;
  }), ['[ad]', '[bc]', '[d]', '[ba]']);

  await load('<form title=f id=f><x-field title=a name=x></x-field><input title=b name=y></form><x-field title=c name=x form=f></x-field>');
  check('custom elements become controls', await ev(() => {
    const f = $('f'), out = [show(f.elements), show(f.x)];
    customElements.define('x-field', class extends HTMLElement { static formAssociated = true; constructor() { super(); out.push(show(f.elements)); } });
    out.push(show(f.elements), show(f.x));
    return out;
  }), ['[b]', '-', '[b]', '[ab]', '[abc]', '[ac]']);

  // Who is checked, and who is invalid by script and by selector.
  await load('<form id=f><input type=radio title=a name=q required><input type=radio title=b name=q></form><input type=radio title=c name=q checked><input type=radio title=d name=q form=g><form id=g></form>');
  check('radio groups', await ev(() => {
    const [a, b, c, d] = ['a', 'b', 'c', 'd'].map($), all = [a, b, c, d], out = [];
    const look = () => [all.filter(r => r.checked), all.filter(r => !r.validity.valid), all.filter(r => r.matches(':invalid'))].map(l => l.map(show).join('')).join(' ');
    const step = change => { look(); change(); out.push(look()); };
    step(() => {});
    step(() => { d.checked = true; });
    step(() => { d.setAttribute('form', 'f'); });
    step(() => { d.name = 'p'; });
    step(() => { b.click(); });
    step(() => { a.checked = true; });
    step(() => { a.checked = false; });
    step(() => { document.body.append(b); });
    step(() => { b.required = true; });
    step(() => { c.checked = false; });
    step(() => { b.disabled = true; });
    step(() => { a.required = false; });
    step(() => { b.disabled = false; b.setCustomValidity('no'); });
    step(() => { b.setCustomValidity(''); c.type = 'text'; });
    step(() => { b.checked = true; c.type = 'radio'; });
    step(() => { document.getElementById('f').reset(); });
    return out;
  }), ['c ab ab', 'cd ab ab', 'cd  ', 'cd ab ab', 'bcd  ', 'acd  ', 'cd ab ab', 'cd a a', 'cd a a', 'd abc abc', 'd abc ac', 'd bc c', 'd bc bc', 'd b b', 'bd  ', 'b  ']);

  await load('<style>input:invalid{margin-left:50px}</style><input type=radio title=a name=q required><input type=radio title=b name=q><div id=host></div>');
  check('styles follow, and shadow roots are apart', await ev(() => {
    const s = document.getElementById('host').attachShadow({mode: 'open'}), margin = r => parseInt(getComputedStyle(r).marginLeft) === 50, out = [];
    s.innerHTML = '<style>input:invalid{margin-left:50px}</style><input type=radio name=q required><input type=radio name=q>';
    const all = [$('a'), $('b'), ...s.querySelectorAll('input')], look = () => out.push(all.map(r => +margin(r)).join(''));
    look(); all[1].checked = true; look(); all[2].click(); look(); s.append(all[1]); look();
    return out;
  }), ['1111', '0011', '0000', '1000']);

  // Random changes, against what each control says of itself.
  await load('');
  check('random changes', await ev(reference => {
    let seed = 7;
    const rnd = n => (seed = (seed * 48271) % 2147483647) % n, pick = a => a[rnd(a.length)];
    const top = document.createElement('div'), s = document.createElement('div').attachShadow({mode: 'open'}), loose = document.createElement('div');
    document.body.append(top, s.host);
    const places = [top, s, loose], all = [], names = ['p', 'q', 'r'];
    const kinds = ['form', 'input', 'input', 'input', 'div', 'select', 'img'];
    for (let i = 0; i < 49; i++) { const e = document.createElement(kinds[i % 7]); e.title = i; if (e.localName === 'input') e.type = 'radio'; e.setAttribute('name', pick(names)); all.push(e); pick(places).append(e); }
    const forms = all.filter(e => e.localName === 'form'), radios = all.filter(e => e.localName === 'input'), say = l => [...l].map(e => e.title).join();
    const elements = Object.getOwnPropertyDescriptor(HTMLFormElement.prototype, 'elements').get;
    for (let round = 0; round < 1500; round++) {
      const e = pick(all), what = rnd(9);
      if (what < 2) { const to = pick([...places, ...all.filter(x => /form|div/.test(x.localName))]); if (!e.contains(to)) { if (rnd(2)) to.append(e); else to.prepend(e); } }
      else if (what === 2) { if (rnd(4)) e.setAttribute('name', pick(names)); else e.removeAttribute('name'); }
      else if (what === 3) { if (rnd(3)) e.id = pick(names); else e.removeAttribute('id'); }
      else if (what === 4 && e.localName !== 'form') { if (rnd(2)) e.setAttribute('form', pick(names)); else e.removeAttribute('form'); }
      else if (what === 5) pick(radios).type = pick(['radio', 'radio', 'radio', 'text', 'image']);
      else if (what === 6) pick(radios).toggleAttribute('required');
      else if (what === 7) { const r = pick(radios); if (r.type === 'radio') r.checked = !!rnd(3); }
      else if (what === 8 && !rnd(4)) e.remove();
      const f = pick(forms), k = pick(names), root = f.getRootNode(), l = elements.call(f);
      const own = [...root.querySelectorAll('input,select')].filter(c => c.form === f && c.type !== 'image'), named = own.filter(c => c.id === k || c.getAttribute('name') === k);
      if (say(l) !== say(own)) return `round ${round}: elements ${say(l)} for ${say(own)}`;
      for (const got of [l.namedItem(k), ...named.length ? [f[k]] : []]) if (say(got === null ? [] : got.title ? [got] : got) !== say(named)) return `round ${round}: named ${k} for ${say(named)}`;
      const r = pick(radios), name = r.getAttribute('name');
      // Chromium miscounts required buttons after enough moves.
      if (r.type !== 'radio' || reference) continue;
      const near = [...r.getRootNode().querySelectorAll?.('input') || [], r], group = near.filter(x => x.type === 'radio' && x.getAttribute('name') === name && x.form === r.form);
      const missing = !!name && group.some(x => x.required) && !group.some(x => x.checked);
      // Outside of a document only a form keeps to one of each.
      if (name && r.checked && r.isConnected && group.some(x => x.checked && x !== r)) return `round ${round}: two are checked`;
      if (r.validity.valueMissing !== missing) return `round ${round}: missing is not ${missing}`;
      if (r.matches(':invalid') !== missing) return `round ${round}: :invalid is not ${missing}`;
    }
    return 'ok';
  }, reference), 'ok');

  // Each of these takes far longer when every lookup goes through the whole form.
  const quick = async (name, html, f) => {
    await load(html);
    const start = Date.now();
    check(name, await Promise.race([ev(f), new Promise(r => setTimeout(r, 8000, 'not done after 8 seconds'))]), true);
    console.log(`${name} took ${Date.now() - start} ms`);
  };
  await quick('a long form, read and filled by name', '', () => {
    document.body.innerHTML = '<form>' + Array.from({length: 3000}, (_, i) => `<input name=n${i} value=${i}>`).join('') + '</form>';
    const f = document.forms[0];
    for (let i = 0; i < 3000; i++) { if (f['n' + i].value !== String(i) || f.elements[i].name !== 'n' + i) return i; f.elements['n' + i].value = 'x' + i; }
    return f.elements.n2999.value === 'x2999';
  });
  const questions = n => { document.body.innerHTML = '<form>' + Array.from({length: n}, (_, i) => [1, 2, 3, 4].map(v => `<input type=radio name=q${i} value=${v} required>`).join('')).join('') + '</form>'; };
  if (!failed) await quick('many radio groups, checked and validated by script', '', `(${questions})(3000), (() => {
    const f = document.forms[0], some = f.querySelectorAll('[value="3"]');
    if (f.checkValidity()) return 'valid';
    for (const r of some) r.checked = true;
    return f.checkValidity();
  })()`);
  if (!failed) await quick('many radio groups in styles', '', `(${questions})(6000), (() => {
    const s = document.createElement('style'), f = document.forms[0];
    s.textContent = 'input:invalid{margin-left:50px}';
    document.head.append(s);
    const before = f.offsetHeight > 0 && getComputedStyle(f[1]).marginLeft;
    f[2].checked = true;
    return before === '50px' && getComputedStyle(f[1]).marginLeft !== '50px';
  })()`);
  check('no page errors', errors, []);
} catch (e) { failed++; console.log(e); } finally { host?.kill('SIGKILL'); if (reference) await browser?.close(); }
console.log(`form lookups: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
