// Text put into an editor at once must end up as if it had been typed, and
// neither that nor the text of a long range may cost more for every character
// or node before it. KS_HOST names a native host; without it the Node host runs.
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

// `|` is the caret, or both ends of a selection.
const EDITORS = [
  '<p>some| text</p>', '<p>some |text</p>', '<p>some| </p>', '<p>some|</p>', '<p>|some</p>',
  '<p><b>some|</b> text</p>', '<p>a <b>|some</b></p>', '<p>some|<br></p>', '<p>|<br></p>', '<p>so|me te|xt</p>',
  '<p>so|me</p><p>te|xt</p>', '<ul><li>one|</li><li>two</li></ul>', '<a href="http://x/">li|nk</a>',
  '<table><tbody><tr><td>a|</td><td>b</td></tr></tbody></table>', '<p>a<span contenteditable="false">no</span>b| c</p>',
  '<pre>one|\ntwo</pre>', ...['pre-wrap', 'pre-line', 'break-spaces', 'nowrap'].map(w =>
    `<p style="white-space: ${w}">one |two\nthree</p><p style="white-space: ${w}">x|\ny</p>`),
];
const TEXTS = ['two words', ' a b ', 'a  b   cd    e', 'a\u00a0b \u00a0 c', 'a\tb c\td',
  'one two\nx  y\n', '\u{1f600} e\u0301 \u{1f600}\u{1f600}', '   '];

try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage();
  await page.setContent('<!doctype html><body>');

  const typed = await page.evaluate(([editors, texts]) => {
    const place = html => {
      document.body.innerHTML = `<div contenteditable>${html}</div>`;
      const editor = document.body.firstChild, points = [];
      const walk = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
      while (walk.nextNode()) for (let at; (at = walk.currentNode.data.indexOf('|')) >= 0;) {
        walk.currentNode.deleteData(at, 1);
        points.push([walk.currentNode, at]);
      }
      const first = points[0], last = points.length === 2 && !html.includes('white-space') ? points[1] : first;
      editor.focus();
      getSelection().setBaseAndExtent(...first, ...last);
      return editor;
    };
    const state = editor => {
      const {focusNode, focusOffset} = getSelection(), before = document.createRange();
      before.setStart(editor, 0);
      before.setEnd(focusNode, focusOffset);
      return [editor.innerHTML, focusNode.nodeName, focusOffset, before.toString().length].join(' # ');
    };
    const wrong = [];
    for (const html of editors) for (const text of texts) {
      let editor = place(html);
      for (let i = 0; i < text.length; i++) document.execCommand('insertText', false, text[i]);
      const want = state(editor);
      editor = place(html);
      const start = editor.innerHTML, events = [];
      editor.addEventListener('input', e => events.push(e.inputType, e.data));
      const done = document.execCommand('insertText', false, text), got = state(editor);
      document.execCommand('undo');
      const undone = editor.innerHTML;
      document.execCommand('redo');
      if (got !== want || !done || events[0] !== 'insertText' || events[1] !== text || undone !== start || state(editor) !== got)
        wrong.push({html, text, want, got, done, events, undone, redone: state(editor)});
    }
    return wrong;
  }, [EDITORS, TEXTS]);
  assert.deepEqual(typed, []);
  console.log('ok text inserted at once equals typed text');

  const changes = await page.evaluate(() => {
    document.body.innerHTML = '<div contenteditable><p>Some text</p></div>';
    const text = document.querySelector('p').firstChild;
    getSelection().collapse(text, text.length);
    const seen = new MutationObserver(() => {});
    seen.observe(document.body, {subtree: true, childList: true, characterData: true});
    document.execCommand('insertText', false, 'two  words '.repeat(100));
    return seen.takeRecords().length;
  });
  assert.ok(changes < 50, `${changes} changes for one long text`);
  console.log('ok a long text takes few changes');

  // Every pair of points in a small tree, against a walk that asks for each
  // text where it is.
  const ranges = await page.evaluate(() => {
    document.body.innerHTML = '<p>ab<b>c</b></p><!--n--><p></p>d<div><i></i><span>e<br>fg</span> </div><hr>';
    const points = [];
    const collect = n => {
      for (let i = 0; i <= (n.data ?? n.childNodes).length; i++) points.push([n, i]);
      n.childNodes.forEach(collect);
    };
    collect(document.body);
    const wrong = [], range = document.createRange();
    for (const start of points) for (const end of points) {
      range.setStart(...start);
      range.setEnd(...start);
      if (range.comparePoint(...end) < 0) continue;
      range.setEnd(...end);
      const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      let want = '';
      while (walk.nextNode()) {
        const n = walk.currentNode;
        for (let i = 0; i < n.length; i++) if (range.isPointInRange(n, i) && range.isPointInRange(n, i + 1)) want += n.data[i];
      }
      const got = [range.toString(), range.cloneContents().textContent];
      // Only the elements that hold an end or lie between the two are copied.
      const parts = [...document.body.querySelectorAll('*')].filter(e => range.commonAncestorContainer !== e
        && range.commonAncestorContainer.contains(e) && range.intersectsNode(e)
        && (e.contains(start[0]) || e.contains(end[0]) || range.comparePoint(e.parentNode, [].indexOf.call(e.parentNode.childNodes, e)) === 0));
      if (got[0] !== want || got[1] !== want || range.cloneContents().querySelectorAll('*').length !== parts.length)
        wrong.push([start[0].nodeName, start[1], end[0].nodeName, end[1], want, ...got, parts.length]);
    }
    return wrong;
  });
  assert.deepEqual(ranges, []);
  console.log('ok text and copy of every range in a tree');

  // This took over a minute while every node was compared with the end.
  const long = page.evaluate(() => {
    document.body.innerHTML = '<p>row <b>x</b></p>'.repeat(8000);
    getSelection().selectAllChildren(document.body);
    const range = getSelection().getRangeAt(0);
    return [range.toString().length, getSelection().toString().length > 40000, range.cloneContents().childNodes.length];
  });
  assert.deepEqual(await Promise.race([long, delay(20000, 'too slow', {ref: false})]), [40000, true, 8000]);
  console.log('ok the text of a long range');
} finally {
  host.kill();
  await Promise.race([exited, delay(2000)]);
  if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
}
process.exit();
