// Rules that a script adds, changes and takes out reach the engine together,
// before it next needs them. Whatever is asked in between has to know of them,
// and many rules must not take quadratic time.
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
  await page.setContent('<!doctype html><style id=own>p { color: rgb(1, 0, 0) }</style><body><p>text</p><svg><a></a></svg>');

  const rows = await page.evaluate(async () => {
    const rows = [], own = document.getElementById('own'), sheet = own.sheet, p = document.querySelector('p');
    const color = (e = p) => getComputedStyle(e).color.match(/\d+/)[0];
    const read = (what, e) => rows.push(`${what} ${color(e)}`);
    const add = (n, at = sheet.cssRules.length) => sheet.insertRule(`p { color: rgb(${n}, 0, 0) }`, at);
    // The first change writes the sheet at once, the next ones wait.
    add(2); add(3);
    read('append');
    add(4, 0); add(5, 2);
    read('before the last');
    const last = sheet.cssRules[4];
    sheet.deleteRule(3); sheet.deleteRule(3);
    read('delete');
    last.style.color = 'rgb(6, 0, 0)';
    read('deleted rule');
    const kept = sheet.cssRules[2];
    kept.style.color = 'rgb(7, 0, 0)';
    read('style');
    kept.selectorText = 'b';
    read('selector');
    kept.selectorText = 'p';
    rows.push(`same rule ${kept === sheet.cssRules[2]}`, `text ${own.textContent}`);

    // Rules in rules, and conditions.
    sheet.insertRule('@media all { p { color: rgb(8, 0, 0) } }', 3);
    sheet.cssRules[3].insertRule('p { color: rgb(9, 0, 0) }', 1);
    read('in media');
    sheet.cssRules[3].media.mediaText = 'print';
    read('print');
    sheet.insertRule('@supports (color: red) { p { color: rgb(10, 0, 0) } }', 4);
    sheet.insertRule('@supports (color: none of these) { p { color: rgb(11, 0, 0) } }', 5);
    read('supports');
    sheet.insertRule('@layer a { p { color: rgb(12, 0, 0) } }', 6);
    read('layer');
    for (const bad of ['p {} p {}', ':no-such { color: red }', '']) {
      try { sheet.insertRule(bad, 0); } catch (e) { rows.push(e.name); }
    }
    try { sheet.insertRule('p {}', 99); } catch (e) { rows.push(e.name); }
    read('refused');

    // What reads the sheet before the engine has it.
    add(13);
    sheet.disabled = true;
    read('disabled');
    sheet.disabled = false;
    read('enabled');
    add(14);
    rows.push(`rules ${sheet.cssRules.length} ${sheet.cssRules[8].cssText}`);
    add(15);
    own.append('p { color: rgb(16, 0, 0) }');
    read('new text');
    rows.push(`new rules ${own.sheet.cssRules.length} ${own.sheet === sheet}`);
    own.sheet.insertRule('p { color: rgb(17, 0, 0) }', 2);
    own.sheet.insertRule('p { color: rgb(18, 0, 0) }', 3);
    document.body.append(own);
    read('moved');

    // Names of the whole sheet, which only some rules may follow.
    const other = document.head.appendChild(document.createElement('style')).sheet;
    other.insertRule('@namespace s url(http://www.w3.org/2000/svg);');
    other.insertRule('s|a { color: rgb(19, 0, 0) }', 1);
    other.insertRule('s|a { color: rgb(20, 0, 0) }', 2);
    read('namespace', document.querySelector('a'));
    try { other.insertRule('t|a {}', 3); } catch (e) { rows.push(e.name); }
    try { other.deleteRule(0); } catch (e) { rows.push(e.name); }
    other.deleteRule(2); other.deleteRule(1); other.deleteRule(0);
    try { other.insertRule('s|a {}', 0); } catch (e) { rows.push(e.name); }
    other.insertRule('i {}'); other.insertRule('b {}');
    const load = new Promise(done => setTimeout(done, 50));
    other.insertRule('@import url("data:text/css,p{color:rgb(21,0,0)}");');
    own.remove();
    await load;
    read('import');
    other.deleteRule(0);
    read('import deleted');
    other.insertRule('@font-face { font-family: F; src: url(data:,) }', 0);
    other.insertRule('b {}', 0);
    rows.push(`fonts ${[...document.fonts].map(f => f.family)}`);
    other.deleteRule(1);
    rows.push(`no fonts ${document.fonts.size}`);
    return rows;
  });
  assert.deepEqual(rows, [
    'append 3', 'before the last 3', 'delete 5', 'deleted rule 5', 'style 7', 'selector 1', 'same rule true',
    'text p { color: rgb(1, 0, 0) }', 'in media 9', 'print 7', 'supports 10', 'layer 10',
    'SyntaxError', 'SyntaxError', 'SyntaxError', 'IndexSizeError', 'refused 10', 'disabled 0', 'enabled 13',
    'rules 9 p { color: rgb(14, 0, 0); }', 'new text 16', 'new rules 2 false', 'moved 16',
    'namespace 20', 'SyntaxError', 'InvalidStateError', 'SyntaxError', 'import 21', 'import deleted 0',
    'fonts F', 'no fonts 0',
  ]);

  // Keep the sheet alive across replacement, but not its cached rule list.
  await page.evaluate(() => {
    const s = window.keptSheet = new CSSStyleSheet();
    s.replaceSync('a {} b {}');
    s.insertRule('p {}');
    window.oldRule = new WeakRef(s.cssRules[1]);
    s.replaceSync('');
  });
  const session = await page.context().newCDPSession(page);
  await session.send('HeapProfiler.collectGarbage');
  assert.equal(await page.evaluate(() => window.oldRule.deref() === undefined), true);

  // An inspector replacement supersedes any rule texts still waiting to be joined.
  await page.setContent('<style>p { color: red }</style><p>text</p>');
  const added = once(session, 'CSS.styleSheetAdded');
  await session.send('DOM.enable');
  await session.send('CSS.enable');
  const [{header: {styleSheetId}}] = await added;
  await page.evaluate(() => {
    const sheet = document.styleSheets[0];
    sheet.insertRule('div {}');
    sheet.insertRule('span {}');
  });
  await session.send('CSS.setStyleSheetText', {styleSheetId, text: 'p { color: green }'});
  assert.deepEqual(await page.evaluate(() => [
    getComputedStyle(document.querySelector('p')).color, document.styleSheets[0].cssRules.length,
  ]), ['rgb(0, 128, 0)', 1]);
  await session.detach();

  // Nothing but the picture asks for the sheet.
  await page.setContent('<!doctype html><style></style><body>');
  const shots = [];
  for (const color of ['red', 'lime', 'blue']) {
    await page.evaluate(color => { const s = document.styleSheets[0]; s.insertRule(`body { background: ${color} }`, s.cssRules.length); }, color);
    shots.push((await page.screenshot()).toString('base64'));
  }
  assert.equal(new Set(shots).size, 3);

  // Both took more than 20 seconds when each rule cost as much as the sheet.
  const many = (what, run) => Promise.race([page.evaluate(run), delay(10000, `${what} took too long`, {ref: false})]);
  assert.equal(await many('inserting', () => {
    const s = document.head.appendChild(document.createElement('style')).sheet;
    for (let i = 0; i < 3500; i++) s.insertRule(`.c${i} { color: rgb(0, 0, 1) }`, s.cssRules.length);
    return s.cssRules.length;
  }), 3500);
  assert.equal(await many('reading', () => {
    const s = document.head.appendChild(document.createElement('style'));
    s.textContent = Array.from({length: 20000}, (_, i) => `.c${i}{color:red}`).join('');
    return s.sheet.cssRules.length;
  }), 20000);
  console.log('ok sheet rules');
} finally {
  host.kill();
  await Promise.race([exited, delay(2000)]);
  if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
}
process.exit();
