// A new value, state, selection or focus of one control: what follows from it anywhere on
// the page is up to date, the same as after a restyle and layout of everything, and does
// not cost as much as one.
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
  const page = await browser.newPage({viewport: {width: 400, height: 240}});
  page.setDefaultTimeout(20000);
  const load = async (css, body) => {
    await page.goto('about:blank');
    await page.setContent(`<!doctype html><style>${css}</style><body>${body}`);
    await page.evaluate(() => {
      window.trees = () => {
        const all = [document];
        for (const tree of all) for (const e of tree.querySelectorAll('*')) all.push(...[e.shadowRoot, e.contentDocument].filter(Boolean));
        return all;
      };
      window.$ = t => trees().map(tree => tree.querySelector(`[title=${t}]`)).find(Boolean);
      window.titled = () => trees().flatMap(tree => [...tree.querySelectorAll('[title]')]);
      // The titles of what is red.
      window.red = () => titled().filter(e => getComputedStyle(e).color === 'rgb(255, 0, 0)').map(e => e.title).join('');
      window.all = () => titled().map(e => {
        const r = e.getBoundingClientRect(), s = getComputedStyle(e);
        return [e.title, s.color, s.fontSize, r.x, r.y, r.width, r.height, e.scrollWidth, e.scrollHeight, e.scrollLeft].join(' ');
      });
      window.restyle = () => {
        for (const tree of trees()) {
          const s = (tree.head ?? tree).appendChild(document.createElement('style'));
          s.textContent = `.none${Math.random()}{}*{--none:1}`;
          document.body.offsetWidth;
          s.remove();
        }
        document.body.offsetWidth;
      };
    });
  };
  const shot = () => page.screenshot({caret: 'initial'});
  // Each step changes something, and what `look` then says is expected.
  const run = async (name, css, body, look, steps) => {
    await load(css, body);
    await page.evaluate(look);
    for (const [change, want] of steps) {
      const at = `${name}, ${change}`;
      await page.evaluate(change);
      const plain = await shot(); // no script has looked yet
      check(at, await page.evaluate(look), want);
      const now = await page.evaluate('all()');
      await page.evaluate('restyle()');
      check(`${at}, all styled again`, now, await page.evaluate('all()'));
      if (!plain.equals(await shot())) check(`${at}, painted`, 'as after a restyle', 'otherwise');
    }
  };

  await run('validity', 'form:invalid p, form:invalid ~ i, fieldset:invalid > b, fieldset:invalid + u, input:invalid {color: red}',
    '<form id=f><fieldset><input title=a required value=x><b title=b>b</b></fieldset><u title=u>u</u><p title=p>p</p></form><i title=i>i</i><input title=o form=f>', 'red()', [
      ["$('a').value = ''", 'abupi'], ["$('a').value = 'y'", ''], ["$('o').setCustomValidity('no')", 'pio'], ["$('o').setCustomValidity('')", ''],
      ["$('o').required = true", 'pio'], ["$('o').value = 'z'", ''], ["$('a').setCustomValidity('no')", 'abupi'],
      ["$('a').disabled = true", ''], ["$('a').disabled = false", 'abupi'], ["$('a').readOnly = true", ''], ["$('a').readOnly = false", 'abupi'], ["document.querySelector('fieldset').disabled = true", '']]);
  await run('controls that come and go', 'form:invalid p, fieldset:invalid b, input:invalid + i, select:has([title=y]:checked) + u {color: red}',
    '<form title=f><p title=p>p</p><fieldset title=g><b title=b>b</b></fieldset><input type=radio name=n title=r required><i title=i>i</i></form><select title=s><option title=x>x<option title=y>y</select><u title=u>u</u><s title=k></s>', 'red()', [
      ["$('r').required = false", ''], ["$('g').insertAdjacentHTML('beforeend', '<div><input title=a required></div>')", 'pb'], ["$('k').append($('a'))", ''], ["$('g').append($('a'))", 'pb'],
      ["$('a').remove()", ''], ["$('f').insertAdjacentHTML('beforeend', '<div title=w><input><input type=radio name=n title=q required></div>')", 'pi'], ["$('r').checked = true", ''], ["$('r').checked = false", 'pi'],
      ["$('q').checked = true", ''], ["$('q').checked = false", 'pi'], ["$('k').append($('w'))", ''], ["$('f').append($('w'))", 'pi'], ["$('r').remove()", 'p'],
      ["$('x').disabled = true", 'p'], ["$('x').disabled = false", 'p'], ["$('x').remove()", 'pu']]);
  await run('fieldsets', 'fieldset:invalid > b, fieldset:invalid + u, fieldset:valid i {color: red}',
    '<fieldset><i title=i>i</i><b title=b>b</b><fieldset><b title=c>c</b><input title=a required value=x></fieldset><u title=u>u</u></fieldset>', 'red()', [
      ["$('a').value = ''", 'bcu'], ["$('a').value = 'y'", 'i']]);
  await run('another form', 'form:invalid p {color: red}',
    '<form id=f><p title=p>p</p><input title=a required></form><form id=g><p title=q>q</p></form>', 'red()', [
      ["$('a').setAttribute('form', 'g')", 'q'], ["$('a').value = 'x'", ''], ["$('a').removeAttribute('form')", ''], ["$('a').value = ''", 'p']]);
  await run('radio group', 'input:invalid + p {color: red}',
    '<form><input type=radio name=n title=a required><p title=p>p</p><div><input type=radio name=n title=b><p title=q>q</p></div><input type=radio name=m title=c required><p title=r>r</p></form>', 'red()', [
      ["$('b').checked = true", 'r'], ["$('b').checked = false", 'pqr'], ["$('a').click()", 'r'], ["$('c').name = 'n'", ''], ["$('a').type = 'text'", 'pqr']]);
  await run('radio group across fieldsets', 'fieldset:invalid b {color: red}',
    '<section><fieldset><input type=radio name=n required><b title=b>b</b></fieldset></section><div><input type=radio name=n title=x checked></div>', 'red()', [
      ["$('x').checked = false", 'b'], ["$('x').checked = true", '']]);
  await run('siblings', ':checked + p, :checked ~ div b, :indeterminate + p, :placeholder-shown ~ u, :out-of-range + i, input:nth-child(1 of :checked) {color: red}',
    '<input type=checkbox title=a><p title=p>p</p><input title=t placeholder=x value=y><input type=number max=5 title=n><i title=i>i</i><u title=u>u</u><div><s><b title=b>b</b></s></div><input type=checkbox title=c>', 'red()', [
      ["$('a').checked = true", 'apb'], ["$('a').click()", ''], ["$('a').indeterminate = true", 'p'], ["$('t').value = ''", 'pu'], ["$('n').value = 9", 'piu'],
      ["$('n').value = 2; $('t').value = 'x'", 'p'], ["$('c').checked = true", 'pc'], ["$('a').indeterminate = false; $('a').checked = true", 'apb']]);
  await run('has', 'div:has(:checked) b, li:has(+ li :checked), form:has(:invalid), p:has(~ input:placeholder-shown) {color: red}',
    '<div><s><input type=checkbox title=a></s><b title=b>b</b></div><ul><li title=l>l<li><input type=radio title=r></ul><form title=f><input title=t required value=x></form><p title=p>p</p><input title=o placeholder=x value=y>', 'red()', [
      ["$('a').checked = true", 'b'], ["$('r').checked = true", 'bl'], ["$('a').checked = false", 'l'], ["$('t').value = ''", 'lf'], ["$('t').value = 'z'", 'l'], ["$('o').value = ''", 'lp']]);
  await run('options', 'option:checked, option:checked + option, select:invalid + p, select:has([title=c]:checked) + p {color: red}',
    '<select title=s size=4 required><option title=a value="">a<option title=b>b<option title=c>c</select><p title=p>p</p>', 'red()', [
      ["$('s').selectedIndex = 1", 'bc'], ["$('c').selected = true", 'cp'], ["$('s').value = ''", 'ab'], ["$('s').selectedIndex = -1", 'p'], ["$('s').multiple = true; $('a').selected = $('b').selected = true", 'abc']]);
  await run('shadow tree and frame', '::slotted(x) {color: red} input:focus + p {color: red}',
    `<div title=h><template shadowrootmode=open><style>:checked + p, form:invalid b, ::slotted(:checked), :host(:focus-within) i {color: red}</style><input type=checkbox title=a><p title=p>p</p><form><input title=t required value=x><b title=b>b</b></form><i title=i>i</i><slot></slot></template><input type=checkbox title=l></div>
     <iframe srcdoc="<!doctype html><style>form:invalid b, :checked + b, input:focus + b {color: red}</style><form><input title=u required value=x><b title=c>c</b></form>"></iframe>`, 'red()', [
      ["$('a').checked = true", 'p'], ["$('t').value = ''", 'pb'], ["$('l').checked = true", 'lpb'], ["$('t').focus()", 'lpbi'], ["$('t').blur()", 'lpb'], ["$('u').value = ''", 'lpbc'], ["$('u').value = 'x'", 'lpb'], ["$('u').focus()", 'lpbc']]);
  await run('direction', 'input:dir(rtl) + p {color: red}', '<input dir=auto title=a><p title=p>p</p>', 'red()', [
    ["$('a').value = '\\u05d0'", 'p'], ["$('a').value = 'a'", '']]);
  await run('focus', 'input:focus ~ p, form:focus-within b, textarea:focus, div:has(input:focus) {color: red}',
    '<form><input title=a><p title=p>p</p><b title=b>b</b></form><textarea title=t></textarea><div title=d><input title=e></div>', 'red()', [
      ["$('a').focus()", 'pb'], ["$('t').focus()", 't'], ["$('e').focus()", 'd'], ["$('e').blur()", ''], ["$('a').focus()", 'pb'], ["$('a').remove()", '']]);

  // How far a field scrolls, and what is as big as what it shows.
  const long = 'm'.repeat(60);
  await run('scrolling', 'input {width: 80px} textarea {width: 80px; height: 40px} :checked ~ textarea::placeholder {font-size: 60px} input:focus + textarea::placeholder {font-size: 70px}',
    '<input type=checkbox title=c><input title=a><textarea title=t placeholder="w w"></textarea>', "[$('a').scrollWidth > 200, $('a').scrollLeft > 0, $('t').scrollHeight > 60]", [
      [`$('a').value = '${long}'`, [true, false, false]], ["$('a').scrollLeft = 99", [true, true, false]], ["$('a').value = 'm'", [false, false, false]],
      ["$('c').checked = true", [false, false, true]], ["$('c').checked = false", [false, false, false]], ["$('a').focus()", [false, false, true]], ["$('a').blur()", [false, false, false]],
      ["$('t').value = 'm\\n'.repeat(9)", [false, false, true]], ["$('t').value = ''", [false, false, false]]]);
  await run('file button', ':checked ~ input::file-selector-button {padding: 0 60px; font-size: 40px}', '<input type=checkbox title=c><input type=file title=f>', "$('f').offsetHeight > 40", [
    ["$('c').checked = true", true], ["$('c').checked = false", false]]);
  await run('size', '[title=a], textarea {field-sizing: content; anchor-name: --a} textarea:focus::placeholder {font-size: 50px} p {position: absolute; left: anchor(--b right)} [title=a] {anchor-name: --b}',
    '<input title=a value=m><p title=p>p</p><br><textarea title=t placeholder=wide></textarea>',
    "(at => { const now = [$('a').offsetWidth, $('p').offsetLeft, $('t').offsetWidth], was = window.was ?? now; window.was = now; return now.map((n, i) => Math.sign(n - was[i])); })()", [
      ["$('a').value = 'mmmmmm'", [1, 1, 0]], ["$('a').value = 'm'", [-1, -1, 0]], ["$('t').focus()", [0, 0, 1]], ["$('t').blur()", [0, 0, -1]], ["$('t').value = 'a longer text'", [0, 0, 1]]]);

  // The selection in a field and text that is cut off are painted right away.
  await load('input {width: 90px; text-overflow: ellipsis; caret-color: transparent}', `<input title=a value="${long}"><input title=b value=short><textarea title=t>some text</textarea>`);
  let before = await shot();
  for (const change of ["$('a').focus()", "$('a').setSelectionRange(0, 3)", "$('a').setSelectionRange(1, 5)", "$('t').focus(); $('t').select()", "$('t').setSelectionRange(0, 0)", "$('b').select()"]) {
    await page.evaluate(change);
    const now = await shot();
    check(`${change} is painted`, before.equals(now), false);
    await page.evaluate('restyle()');
    check(`${change} is painted as after a restyle`, now.equals(await shot()), true);
    before = now;
  }

  // Twenty changes cost less than a few restyles of a long page.
  await load('p {margin: 0} :checked + b {color: red} input:focus + b {color: blue}', '<input title=a><b>b</b><input type=checkbox title=c><b>b</b><select title=s><option>1<option>2</select><textarea title=t></textarea><div title=d></div>');
  const slow = await page.evaluate(() => {
    $('d').innerHTML = '<p>some <b>words</b> in a <i>paragraph</i></p>'.repeat(1500);
    const a = $('a'), c = $('c'), s = $('s'), t = $('t'), sheet = document.head.appendChild(document.createElement('style'));
    const time = change => { const start = performance.now(); for (let i = 0; i < 20; i++) { change(i); document.body.offsetHeight; } return performance.now() - start; };
    time(() => {});
    const whole = time(i => { if (i < 5) sheet.textContent = `p{padding-top:${i}px}`; });
    const changes = {
      value: i => { a.value = 'v' + i; }, checked: i => { c.checked = i % 2 === 0; }, selected: i => { s.selectedIndex = i % 2; },
      caret: i => { a.setSelectionRange(i % 2, 2); }, focus: i => { (i % 2 ? a : t).focus(); }};
    return Object.keys(changes).filter(k => time(changes[k]) > whole);
  });
  check('changes that cost as much as five restyles in twenty', slow, []);
  console.log(`${passed} passed, ${failed} failed`);
} finally {
  await browser?.close().catch(() => {});
  host?.kill('SIGKILL');
}
process.exit(failed ? 1 : 0);
