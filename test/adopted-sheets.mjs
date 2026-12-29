// A sheet shared by many roots: every change must reach all of them, and a
// root that adopts it must not make the others write out their sheets again.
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
  await page.route('http://sheets.test/**', route => route.fulfill({contentType: 'text/html', body: '<!doctype html><body>'}));
  await page.goto('http://sheets.test/one/page');

  const shared = await page.evaluate(async () => {
    const make = (text, options) => { const s = new CSSStyleSheet(options); s.replaceSync(text); return s; };
    const root = () => {
      const r = document.body.appendChild(document.createElement('div')).attachShadow({mode: 'open'});
      r.innerHTML = '<span>text</span>';
      return r;
    };
    const roots = [root(), root(), root()], rows = [];
    const sheet = make('span { color: rgb(1, 0, 0) }'), over = make('span { color: rgb(2, 0, 0) }');
    const read = what => rows.push([what, ...roots.map(r => getComputedStyle(r.querySelector('span')).color.match(/\d+/)[0])].join(' '));
    roots[0].adoptedStyleSheets = [sheet];
    roots[1].adoptedStyleSheets.push(sheet, over);
    read('adopted');
    sheet.replaceSync('span { color: rgb(3, 0, 0) }');
    read('replaceSync');
    sheet.insertRule('span { color: rgb(4, 0, 0) }', 1);
    read('insertRule');
    sheet.cssRules[1].style.color = 'rgb(5, 0, 0)';
    read('rule style');
    sheet.deleteRule(1);
    read('deleteRule');
    await sheet.replace('span { color: rgb(6, 0, 0) }');
    read('replace');
    roots[1].adoptedStyleSheets.reverse();
    read('reverse');
    roots[1].adoptedStyleSheets = [sheet, over, sheet];
    read('twice');
    sheet.media.mediaText = 'print';
    read('print');
    sheet.media.mediaText = '';
    read('all media');
    sheet.disabled = true;
    read('disabled');
    sheet.disabled = false;
    read('enabled');
    roots[1].adoptedStyleSheets.splice(2, 1);
    read('splice');
    // Empty for a while, then back: later changes have to find it again.
    roots[0].adoptedStyleSheets = [];
    sheet.replaceSync('span { color: rgb(7, 0, 0) }');
    read('emptied');
    roots[0].adoptedStyleSheets = [sheet];
    sheet.replaceSync('span { color: rgb(8, 0, 0) }');
    read('again');
    const {host} = roots[0];
    host.remove();
    sheet.replaceSync('span { color: rgb(9, 0, 0) }');
    document.body.append(host);
    read('attached');
    const frame = document.body.appendChild(document.createElement('iframe'));
    try { roots[2].adoptedStyleSheets = [sheet, new frame.contentWindow.CSSStyleSheet()]; } catch (e) { rows.push(e.name); }
    read('foreign');
    document.adoptedStyleSheets = [make('div { color: rgb(10, 0, 0) }')];
    read('document');
    return rows;
  });
  assert.deepEqual(shared, [
    'adopted 1 2 0', 'replaceSync 3 2 0', 'insertRule 4 2 0', 'rule style 5 2 0', 'deleteRule 3 2 0',
    'replace 6 2 0', 'reverse 6 6 0', 'twice 6 6 0', 'print 0 2 0', 'all media 6 6 0', 'disabled 0 2 0',
    'enabled 6 6 0', 'splice 6 2 0', 'emptied 0 2 0', 'again 8 2 0', 'attached 9 2 0',
    'NotAllowedError', 'foreign 9 2 0', 'document 9 2 10',
  ]);

  // Page properties on the observable array must not affect engine bookkeeping.
  const changed = await page.evaluate(() => {
    const root = document.body.appendChild(document.createElement('div')).attachShadow({mode: 'open'});
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(':host { margin-left: 5px }');
    root.adoptedStyleSheets = [sheet];
    root.adoptedStyleSheets.includes = () => false;
    sheet.replaceSync(':host { margin-left: 11px }');
    return getComputedStyle(root.host).marginLeft;
  });
  assert.equal(changed, '11px');

  // The URLs in a sheet keep the base it was made with. When the document moves,
  // the next change has to correct the roots that adopted a sheet before.
  const moved = await page.evaluate(() => {
    const [first, second] = [0, 1].map(() => document.body.appendChild(document.createElement('div')).attachShadow({mode: 'open'}));
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(':host { background-image: url(a.png) }');
    first.adoptedStyleSheets = [sheet];
    history.pushState(null, '', '/two/page');
    second.adoptedStyleSheets = [sheet];
    return [first, second].map(r => getComputedStyle(r.host).backgroundImage);
  });
  assert.deepEqual(moved, Array(2).fill('url("http://sheets.test/one/a.png")'));

  // Writing a sheet out asks for its media, so that counts the work without a clock.
  const reads = await page.evaluate(() => {
    const sheet = new CSSStyleSheet(), {media} = sheet, count = 200;
    let reads = 0;
    sheet.replaceSync('span { color: red }');
    Object.defineProperty(sheet, 'media', {get() { reads++; return media; }});
    for (let i = 0; i < count; i++)
      document.body.appendChild(document.createElement('div')).attachShadow({mode: 'open'}).adoptedStyleSheets = [sheet];
    const adopting = reads / count;
    reads = 0;
    for (let i = 0; i < count; i++) new CSSStyleSheet().replaceSync('b { color: red }');
    return {adopting, unrelated: reads / count};
  });
  assert.ok(reads.adopting <= 4 && reads.unrelated <= 4, `writes of the shared sheet per step: ${JSON.stringify(reads)}`);
  await browser.close();
  console.log('ok   adopted sheets', JSON.stringify(reads));
} finally {
  host.kill();
  await exited;
}
