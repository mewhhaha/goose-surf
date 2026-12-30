// Blocks pasted into a paragraph: the tree, the caret, undo, redo and which
// elements survive. Neighbors leave the paragraph together, so that pasting
// more of them does not split it again for each.
// KS_HOST names a native host; without it the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const native = process.env.KS_HOST;
const host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'], {stdio: ['ignore', 'pipe', 'inherit']});
const exited = once(host, 'exit');

// The bar shows where the caret is.
const paste = ([html, pasted]) => {
  document.body.innerHTML = '<div id=editor contenteditable></div>';
  editor.innerHTML = html;
  const walk = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
  while (walk.nextNode() && !walk.currentNode.data.includes('|'));
  const text = walk.currentNode, at = text.data.indexOf('|'), before = [...editor.querySelectorAll('*')];
  text.deleteData(at, 1);
  editor.focus();
  if (text.length) getSelection().collapse(text, at);
  else { const from = text.parentNode; text.remove(); getSelection().collapse(from, 0); }
  const start = editor.innerHTML;
  document.execCommand('insertHTML', false, pasted);
  const result = {html: editor.innerHTML, caret: [getSelection().focusNode === editor ? 'editor' : getSelection().focusNode.nodeName, getSelection().focusOffset].join(' '),
    left: before.filter(e => e.isConnected).length + ' of ' + before.length};
  document.execCommand('undo');
  const undone = editor.innerHTML;
  document.execCommand('redo');
  const redone = editor.innerHTML;
  return {result, undo: undone === start, redo: redone === result.html};
};
try {
  let said = '';
  while (!/ws:\S+/.test(said)) said += String((await once(host.stdout, 'data'))[0]);
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(said)[0]);
  const page = await browser.contexts()[0].newPage();
  await page.setContent('<!doctype html><body>');
  const cases = [
    ["<p>one tw|o</p>","<p>a</p><p>b</p><p>c</p><p>d</p>",{"html":"<p>one tw</p><p>a</p><p>b</p><p>c</p><p>d</p><p>o</p>","caret":"editor 5","left":"1 of 1"}],
    ["<p>one|</p>","<p>a</p><p>b</p><p>c</p>",{"html":"<p>one</p><p>a</p><p>b</p><p>c</p>","caret":"editor 4","left":"0 of 1"}],
    ["<p>|one</p>","<p>a</p><p>b</p><p>c</p>",{"html":"<p>a</p><p>b</p><p>c</p><p>one</p>","caret":"editor 3","left":"1 of 1"}],
    ["<p>|</p>","<p>a</p><p>b</p><p>c</p>",{"html":"<p>a</p><p>b</p><p>c</p>","caret":"editor 3","left":"0 of 1"}],
    ["<p>on|e</p>","<p>a</p>\n<p>b</p>\n<p>c</p><p>d</p>",{"html":"<p>on</p><p>a</p><p>\n</p><p>b</p><p>\n</p><p>c</p><p>d</p><p>e</p>","caret":"editor 7","left":"1 of 1"}],
    ["<p>on|e</p>","<p>a<br></p><p><br></p><p>b<br><br></p><p></p><p>c</p>",{"html":"<p>on</p><p>a</p><p><br></p><p>b<br><br></p><p></p><p>c</p><p>e</p>","caret":"editor 6","left":"1 of 1"}],
    ["<p style=\"color: red\" id=\"home\">on|e</p>","<p>a</p><h2>b</h2><ul><li>c</li><li><i>d</i></li></ul><p style=\"color: blue\">e</p><blockquote><p>f</p></blockquote>",{"html":"<p style=\"color: red\" id=\"home\">on</p><p><font color=\"#ff0000\">a</font></p><h2><font color=\"#ff0000\">b</font></h2><ul><li><font color=\"#ff0000\">c</font></li><li><font color=\"#ff0000\"><i>d</i></font></li></ul><p style=\"color: blue\">e</p><blockquote><p><font color=\"#ff0000\">f</font></p></blockquote><p style=\"color: red\">e</p>","caret":"editor 6","left":"1 of 1"}],
    ["<p>on|e</p>","<table><tbody><tr><td>a</td></tr></tbody></table><pre>b\nc</pre><hr><div>d</div>",{"html":"<p>on</p><table><tbody><tr><td>a</td></tr></tbody></table><pre>b\nc</pre><hr><div>d</div><p>e</p>","caret":"editor 5","left":"1 of 1"}],
    ["<p>on|e</p>","a<p>b</p><p>c</p><b>d</b><p>e</p><p>f</p>g",{"html":"<p>ona</p><p>b</p><p>c</p><p><b>d</b></p><p>e</p><p>f</p><p>ge</p>","caret":"P 1","left":"1 of 1"}],
    ["<p>o<b>n|e</b></p>","<p>a</p><p><i>b</i></p><p>c</p>",{"html":"<p>o<b>n</b></p><p><b>a</b></p><p><b><i>b</i></b></p><p><b>c</b></p><p><b>e</b></p>","caret":"editor 4","left":"2 of 2"}],
    ["<p>o<b>n|e</b></p>","x<p>a</p><p><i>b</i></p><p>c</p>",{"html":"<p>o<b>nx</b></p><p><b>a</b></p><p><b><i>b</i></b></p><p><b>c</b></p><p><b>e</b></p>","caret":"editor 4","left":"2 of 2"}],
    ["<ul><li>on|e</li><li>two</li></ul>","<li>a</li><li>b</li><li>c</li>",{"html":"<ul><li>on</li><li>a</li><li>b</li><li>c</li><li>e</li><li>two</li></ul>","caret":"UL 4","left":"3 of 3"}],
    ["<ul><li><p>on|e</p></li></ul>","<p>a</p><p>b</p><p>c</p>",{"html":"<ul><li><p>on</p><p>a</p><p>b</p><p>c</p><p>e</p></li></ul>","caret":"LI 4","left":"3 of 3"}],
    ["<table><tbody><tr><td><p>on|e</p></td></tr></tbody></table>","<p>a</p><p>b</p><h1>c</h1>",{"html":"<table><tbody><tr><td><p>on</p><p>a</p><p>b</p><h1>c</h1><p>e</p></td></tr></tbody></table>","caret":"TD 4","left":"5 of 5"}],
    ["<h1>on|e</h1>","<h1>a</h1><h2>b</h2><p>c</p>",{"html":"<h1>on</h1><h1>a</h1><h2>b</h2><p>c</p><h1>e</h1>","caret":"editor 4","left":"1 of 1"}],
    ["<p>on|e</p>","<div><div>a</div><p>b</p></div><div contenteditable=\"false\">c</div><p style=\"display: inline\">d</p><p>e</p><p>f</p>",{"html":"<p>on</p><div><div>a</div><p>b</p></div><p><div contenteditable=\"false\">c</div></p><p style=\"display: inline\">d</p><p>e</p><p>f</p><p>e</p>","caret":"editor 6","left":"1 of 1"}],
  ];
  for (const [html, pasted, result] of cases) {
    const got = await page.evaluate(paste, [html, pasted]);
    assert.deepEqual(got, {result, undo: true, redo: true}, `${pasted} in ${html}`);
  }

  // Each block that leaves alone has the lines around it looked at again,
  // which asks for the styles of the blocks beside it.
  const looks = count => page.evaluate(count => {
    document.body.innerHTML = '<div id=editor contenteditable><p>some text</p></div>';
    editor.focus();
    getSelection().collapse(editor.firstChild.firstChild, 4);
    const old = Object.getOwnPropertyDescriptor(Node.prototype, 'lastChild');
    let looks = 0;
    Object.defineProperty(Node.prototype, 'lastChild', {configurable: true, get() { looks++; return old.get.call(this); }});
    document.execCommand('insertHTML', false, '<p>more <b>text</b></p>'.repeat(count));
    Object.defineProperty(Node.prototype, 'lastChild', old);
    return [looks, editor.childNodes.length];
  }, count);
  const [few, small] = await looks(50), [many, large] = await looks(100);
  assert.deepEqual([small, large], [52, 102]);
  assert(many - few < 50 * 3.5, `${many - few} looks for 50 more blocks`);
  await browser.close();
  console.log('ok   pasteBlocks');
} finally {
  if (host.exitCode === null) host.kill();
  await exited;
}
