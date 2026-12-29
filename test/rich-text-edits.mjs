// Replacing, deleting and pasting the blocks of an editor: the tree, each
// change that observers see, the caret, undo and redo, and that the work grows
// with the selection and not with its square.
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

// A selection is given as two selectors with an offset in the first child of
// what they find. Without one, everything in the editor is selected.
const start = ({html, from, to, attributes = 'contenteditable'}) => {
  document.body.innerHTML = `<div id=editor ${attributes}>${html}</div>`;
  const editor = document.getElementById('editor'), selection = getSelection();
  const names = new Map([[editor, 'editor']]);
  const name = node => {
    if (!node) return '-';
    if (!names.has(node)) names.set(node, node.nodeType === 3 ? JSON.stringify(node.data) : node.localName + (node.id && '#' + node.id));
    return names.get(node);
  };
  for (let walk = document.createTreeWalker(editor); walk.nextNode();) name(walk.currentNode);
  const text = place => [editor.querySelector(place[0]).firstChild, place[1]];
  editor.focus();
  if (from) selection.setBaseAndExtent(...text(from), ...text(to));
  else selection.selectAllChildren(editor);
  const events = [], records = [], observer = new MutationObserver(list => { records.push(...list); });
  for (const type of ['beforeinput', 'input']) {
    editor.addEventListener(type, e => events.push([type, e.inputType, e.data, ...e.getTargetRanges().map(r =>
      `${name(r.startContainer)} ${r.startOffset} to ${name(r.endContainer)} ${r.endOffset}`)].join(' ')));
  }
  observer.observe(editor, {subtree: true, childList: true, characterData: true});
  window.after = () => ({
    html: editor.innerHTML,
    caret: `${name(selection.focusNode)} ${selection.focusOffset}${selection.isCollapsed ? '' : ' (not collapsed)'}`,
    events: events.splice(0),
    changes: records.splice(0).map(r => r.type === 'childList'
      ? `${name(r.target)}: ${[...r.addedNodes].map(n => '+' + name(n))}${[...r.removedNodes].map(n => '-' + name(n))} between ${name(r.previousSibling)} and ${name(r.nextSibling)}`
      : `${name(r.target)}: text`),
  });
};
try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage();
  await page.setContent('<!doctype html><body>');

  const edit = async (what, key) => {
    await page.evaluate(start, what);
    for (const press of key.split(' ')) await page.keyboard.press(press);
    const edited = await page.evaluate(() => after());
    await page.keyboard.press('Control+z');
    const undone = await page.evaluate(() => after());
    await page.keyboard.press('Control+Shift+z');
    const redone = await page.evaluate(() => after());
    assert.equal(redone.html, edited.html, `redo of ${key} in ${what.html}`);
    assert.equal(undone.html, await page.evaluate(html => {
      const box = document.createElement('div');
      box.innerHTML = html;
      return box.innerHTML;
    }, what.html), `undo of ${key} in ${what.html}`);
    return edited;
  };
  const paste = 'Control+c Control+End Control+v';
  const three = '<p id="a">one</p><p id="b">two</p><p id="c">three</p>';
  const cases = [
    [{html: three}, 'x', {
      html: 'x',
      caret: '"x" 1',
      events: [
        'beforeinput insertText x editor 0 to editor 3',
        'input insertText x',
      ],
      changes: [
        'editor: -p#a between - and p#b',
        'editor: -p#b between - and p#c',
        'editor: -p#c between - and -',
        'editor: +br between - and -',
        'editor: -br between - and -',
        'editor: +"x" between - and -',
      ],
    }],
    [{html: three}, 'Backspace', {
      html: '<p id="a"><br></p>',
      caret: 'p#a 0',
      events: [
        'beforeinput deleteContentBackward  "one" 0 to "three" 5',
        'input deleteContentBackward ',
      ],
      changes: [
        'p#a: -"one" between - and -',
        'p#a: +br between - and -',
        'editor: -p#b between p#a and p#c',
        'p#c: -"three" between - and -',
        'p#c: +br between - and -',
        'p#a: -br between - and -',
        'p#c: -br between - and -',
        'p#a: +br between - and -',
        'editor: -p#c between p#a and -',
      ],
    }],
    [{html: '<p id="a">one</p><p id="b">two</p><p id="c">three</p><p id="d">four</p>', from: ['#a', 1], to: ['#c', 2]}, 'x', {
      html: '<p id="a">oxree</p><p id="d">four</p>',
      caret: '"one" 2',
      events: [
        'beforeinput insertText x "one" 1 to "three" 2',
        'input insertText x',
      ],
      changes: [
        '"one": text',
        'editor: -p#b between p#a and p#c',
        '"three": text',
        'p#c: -"three" between - and -',
        'p#a: +"three" between "one" and -',
        'editor: -p#c between p#a and p#d',
        '"one": text',
      ],
    }],
    [{html: '<p id="a">one</p><div id="i" contenteditable="false">island<p id="n" contenteditable="true">nested</p></div><p id="c">three</p>', from: ['#a', 1], to: ['#c', 2]}, 'x', {
      html: '<p id="a">oxree</p>',
      caret: '"one" 2',
      events: [
        'beforeinput insertText x "one" 1 to "three" 2',
        'input insertText x',
      ],
      changes: [
        '"one": text',
        'editor: -div#i between p#a and p#c',
        '"three": text',
        'p#c: -"three" between - and -',
        'p#a: +"three" between "one" and -',
        'editor: -p#c between p#a and -',
        '"one": text',
      ],
    }],
    [{html: '<div id="i" contenteditable="false">island<div contenteditable="true"><p id="a">one</p><p id="b">two</p></div></div>', from: ['#a', 1], to: ['#b', 2]}, 'x', {
      html: '<div id="i" contenteditable="false">island<div contenteditable="true"><p id="a">oxo</p></div></div>',
      caret: '"one" 2',
      events: [
        'beforeinput insertText x "one" 1 to "two" 2',
        'input insertText x',
      ],
      changes: [
        '"one": text',
        '"two": text',
        'p#b: -"two" between - and -',
        'p#a: +"two" between "one" and -',
        'div: -p#b between p#a and -',
        '"one": text',
      ],
    }],
    [{html: '<ul><li id="a">one</li><li id="b">two</li><li id="c">three</li></ul>', from: ['#a', 1], to: ['#c', 2]}, 'x', {
      html: '<ul><li id="a">oxree</li></ul>',
      caret: '"one" 2',
      events: [
        'beforeinput insertText x "one" 1 to "three" 2',
        'input insertText x',
      ],
      changes: [
        '"one": text',
        'ul: -li#b between li#a and li#c',
        '"three": text',
        'li#c: -"three" between - and -',
        'li#a: +"three" between "one" and -',
        'ul: -li#c between li#a and -',
        '"one": text',
      ],
    }],
    [{html: '<table><tbody><tr><td id="a">one</td><td id="b">two</td></tr><tr><td id="c">three</td><td id="d">four</td></tr></tbody></table>', from: ['#a', 1], to: ['#d', 2]}, 'x', {
      html: '<table><tbody><tr><td id="a">ox</td><td id="b"><br></td></tr><tr><td id="c"><br></td><td id="d">ur</td></tr></tbody></table>',
      caret: '"one" 2',
      events: [
        'beforeinput insertText x "one" 1 to "four" 2',
        'input insertText x',
      ],
      changes: [
        '"one": text',
        'td#b: -"two" between - and -',
        'td#b: +br between - and -',
        'td#c: -"three" between - and -',
        'td#c: +br between - and -',
        '"four": text',
        '"one": text',
      ],
    }],
    [{html: 'one\ntwo\nthree', attributes: 'contenteditable=plaintext-only style=white-space:pre-wrap'}, 'x', {
      html: 'x',
      caret: '"x" 1',
      events: [
        'beforeinput insertText x editor 0 to editor 1',
        'input insertText x',
      ],
      changes: [
        'editor: -"one\\ntwo\\nthree" between - and -',
        'editor: +"x" between - and -',
        '"x": text',
      ],
    }],
    [{html: three}, paste, {
      html: '<p id="a">one</p><p id="b">two</p><p id="c">three</p><p id="a">one</p><p id="b">two</p><p id="c">three</p>',
      caret: 'editor 6',
      events: [
        'beforeinput insertFromPaste  "three" 5 to "three" 5',
        'input insertFromPaste ',
      ],
      changes: [
        'p#c: +p#a,+p#b,+p#c between "three" and -',
        'editor: +p#c between p#b and p#c',
        'p#c: -"three" between - and p#a',
        'p#c: +"three" between - and -',
        'p#c: -p#a between - and p#b',
        'editor: +p#a between p#c and p#c',
        'p#c: -p#b between - and p#c',
        'editor: +p#b between p#a and p#c',
        'p#c: -p#c between - and -',
        'editor: +p#c between p#b and p#c',
        'editor: -p#c between p#c and -',
      ],
    }],
    [{html: '<p id="a">o<b>ne</b></p><p id="b" style="color: red">two</p><p id="c"><i>three</i></p>'}, paste, {
      html: '<p id="a">o<b>ne</b></p><p id="b" style="color: red">two</p><p id="c"><i>three</i></p><p id="a"><i>o<b>ne</b></i></p><p id="b" style="color: red"><i>two</i></p><p id="c"><i>three</i></p>',
      caret: 'editor 6',
      events: [
        'beforeinput insertFromPaste  "three" 5 to "three" 5',
        'input insertFromPaste ',
      ],
      changes: [
        'i: +p#a,+p#b,+p#c between "three" and -',
        'p#c: +i between - and i',
        'i: -"three" between - and p#a',
        'i: +"three" between - and -',
        'i: -p#a between - and p#b',
        'p#c: +p#a between i and i',
        'editor: +p#c between p#b and p#c',
        'p#c: -i between - and p#a',
        'p#c: +i between - and -',
        'p#c: -p#a between - and i',
        'editor: +p#a between p#c and p#c',
        'p#a: +i between - and "o"',
        'p#a: -"o" between i and b',
        'i: +"o" between - and -',
        'p#a: -b between i and -',
        'i: +b between "o" and -',
        'i: -p#b between - and p#c',
        'p#c: +p#b between - and i',
        'p#c: -p#b between - and i',
        'editor: +p#b between p#a and p#c',
        'p#b: +i between - and "two"',
        'p#b: -"two" between i and -',
        'i: +"two" between - and -',
        'i: -p#c between - and -',
        'p#c: +p#c between - and i',
        'p#c: -i between p#c and -',
        'p#c: -p#c between - and -',
        'editor: +p#c between p#b and p#c',
        'editor: -p#c between p#c and -',
      ],
    }],
    [{html: '<ul><li id="a">one</li><li id="b">two</li></ul><p id="c">three</p>', from: ['#a', 1], to: ['#b', 2]}, paste, {
      html: '<ul><li id="a">one</li><li id="b">two</li></ul><p id="c">three</p><ul><li id="a">ne</li><li id="b">tw</li></ul>',
      caret: 'editor 3',
      events: [
        'beforeinput insertFromPaste  "three" 5 to "three" 5',
        'input insertFromPaste ',
      ],
      changes: [
        'p#c: +ul between "three" and -',
        'p#c: -ul between "three" and -',
        'editor: +ul between p#c and -',
      ],
    }],
    [{html: '<p id="a">one</p><p id="b">two</p>', attributes: 'contenteditable=plaintext-only'}, paste, {
      html: '<p id="a">one</p><p id="b">twoone\n\ntwo</p>',
      caret: '"two" 11',
      events: [
        'beforeinput insertFromPaste one\n\ntwo "two" 3 to "two" 3',
        'input insertFromPaste one\n\ntwo',
      ],
      changes: [
        '"two": text',
      ],
    }],
  ];
  for (const [what, key, expected] of cases) assert.deepEqual(await edit(what, key), expected, `${key} in ${what.html}`);

  // How often the editing commands go from node to node, for twice as many paragraphs.
  const steps = async (count, key) => {
    await page.evaluate(start, {html: '<p>some <b>words</b></p>\n'.repeat(count)});
    await page.evaluate(() => {
      window.steps = 0;
      for (const key of ['previousSibling', 'nextSibling']) {
        const {get} = window[key] ??= Object.getOwnPropertyDescriptor(Node.prototype, key);
        Object.defineProperty(Node.prototype, key, {configurable: true, get() { window.steps++; return get.call(this); }});
      }
    });
    for (const press of key.split(' ')) await page.keyboard.press(press);
    return page.evaluate(() => window.steps);
  };
  for (const key of ['x', 'Backspace', paste]) {
    const few = await steps(50, key), many = await steps(100, key);
    assert(few > 50 && many < few * 2.5, `${key} took ${few} steps for 50 paragraphs and ${many} for 100`);
  }
  // The same for formatting text that is twice as deep.
  const depth = async count => {
    await page.evaluate(start, {html: '<span>'.repeat(count) + 'abc' + '</span>'.repeat(count)});
    return page.evaluate(() => {
      const editor = document.querySelector('[contenteditable]'), spans = editor.querySelectorAll('span');
      getSelection().setBaseAndExtent(editor, 0, spans[spans.length - 1], 1);
      let visits = 0;
      const old = Object.getOwnPropertyDescriptor(Node.prototype, 'firstChild');
      Object.defineProperty(Node.prototype, 'firstChild', {configurable: true, get() { visits++; return old.get.call(this); }});
      document.execCommand('fontName', false, 'monospace');
      Object.defineProperty(Node.prototype, 'firstChild', old);
      return visits;
    });
  };
  const shallow = await depth(8), deep = await depth(16);
  assert(deep < shallow * 8, `formatting took ${shallow} visits for a depth of 8 and ${deep} for 16`);
  await browser.close();
  console.log('ok   richTextEdits');
} finally {
  if (host.exitCode === null) host.kill();
  await exited;
}
