// Page tests about editing: the clipboard, line breaks, deleting and the caret.
import assert from 'node:assert/strict';

// Keeps the events that a page hears, with the data they carry.
const listen = page => page.evaluate(() => {
  window.heard = [];
  for (const type of ['beforecopy', 'copy', 'beforecut', 'cut', 'paste', 'beforeinput', 'input']) document.addEventListener(type, e => {
    const store = e.clipboardData || e.dataTransfer;
    heard.push([type, e.target.id, ...(e.inputType ? [e.inputType, e.data] : []), ...(store ? [store.types.join(), store.getData('text/plain')] : [])].join(' ').trim());
  });
});
const heard = page => page.evaluate(() => heard.splice(0));

// Copy, cut and paste tell the page what they do, and the page has a say.
export const clipboardEvents = async ({ page }) => {
  await page.setContent('<!doctype html><textarea id=a>one two</textarea><input id=b><p id=p>plain <i>text</i></p>');
  await listen(page);
  await page.evaluate(() => { a.focus(); a.setSelectionRange(0, 3); });
  await page.keyboard.press('Control+c');
  assert.deepEqual(await heard(page), ['beforecopy a', 'copy a']);
  await page.keyboard.press('Control+x');
  assert.deepEqual(await heard(page), ['beforecut a', 'cut a', 'beforeinput a deleteByCut', 'input a deleteByCut']);
  await page.focus('#b');
  await page.keyboard.press('Control+v');
  assert.deepEqual(await heard(page), ['paste b text/plain one', 'beforeinput b insertFromPaste one', 'input b insertFromPaste one']);
  assert.deepEqual(await page.evaluate(() => [a.value, b.value]), [' two', 'one']);
  // The page's own data, and nothing of what it prevents.
  await page.evaluate(() => {
    a.addEventListener('copy', e => { e.clipboardData.setData('text/plain', 'mine'); e.preventDefault(); window.kept = e.clipboardData; }, { once: true });
    a.focus();
    a.select();
  });
  await page.keyboard.press('Control+c');
  assert.deepEqual(await page.evaluate(() => [kept.types.length, kept.getData('text/plain')]), [0, '']);
  await page.evaluate(() => b.addEventListener('paste', e => { e.clipboardData.setData('text/plain', 'changed'); window.saw = e.clipboardData.getData('text/plain'); e.preventDefault(); }, { once: true }));
  await page.focus('#b');
  await page.keyboard.press('Control+v');
  assert.deepEqual(await page.evaluate(() => [saw, b.value]), ['mine', 'one']);
  await page.keyboard.press('Control+v');
  assert.equal(await page.evaluate(() => b.value), 'onemine');
  // What isn't editable can be copied, and pasting there only tells.
  await heard(page);
  await page.evaluate(() => { b.blur(); getSelection().selectAllChildren(p); });
  await page.keyboard.press('Control+c');
  await page.keyboard.press('Control+v');
  assert.deepEqual(await heard(page), ['beforecopy p', 'copy p', 'paste p text/plain,text/html plain text']);
};

// A password can't be copied or cut, by the keys or by the page.
export const passwordsStay = async ({ page }) => {
  await page.setContent('<input id="old" value="old"><input id="secret" type="password"><textarea id="into"></textarea>');
  await page.evaluate(() => {
    window.events = [];
    for (const type of ['copy', 'cut', 'input']) secret.addEventListener(type, () => events.push(type));
  });
  for (const key of ['Control+c', 'Control+x', 'Control+Insert', 'Shift+Delete']) {
    await page.evaluate(() => { old.focus(); old.select(); into.value = ''; secret.value = 'abc'; });
    await page.keyboard.press('Control+c');
    await page.evaluate(() => { secret.focus(); secret.select(); });
    await page.keyboard.press(key);
    const asked = await page.evaluate(() => [document.queryCommandEnabled('copy'), document.queryCommandEnabled('cut'), document.execCommand('copy'), document.execCommand('cut')]);
    assert.deepEqual(asked, [false, false, true, true], key);
    await page.focus('#into');
    await page.keyboard.press('Control+v');
    assert.deepEqual(await page.evaluate(() => [secret.value, into.value, events]), ['abc', 'old', []], key);
  }
};

// Formatted text stays formatted, comes without scripts, and is plain where
// only plain text fits.
export const pasteFormatted = async ({ page }) => {
  await page.setContent('<!doctype html><div id=a contenteditable>an <b>old</b> tune</div><div id=b contenteditable></div><textarea id=c></textarea><div id=d contenteditable=plaintext-only></div>');
  await page.evaluate(() => { a.focus(); getSelection().selectAllChildren(a); });
  await page.keyboard.press('Control+c');
  for (const id of ['b', 'c', 'd']) { await page.focus('#' + id); await page.keyboard.press('Control+v'); }
  assert.deepEqual(await page.evaluate(() => [b.querySelector('b').textContent, b.textContent, c.value, d.innerHTML]), ['old', 'an old tune', 'an old tune', 'an old tune']);
  await page.evaluate(() => {
    a.addEventListener('copy', e => { e.clipboardData.setData('text/html', '<i onclick="window.ran = 1">x</i><img src="data:," onerror="window.ran = 1"><script>window.ran = 1</scr' + 'ipt>'); e.preventDefault(); }, { once: true });
    b.innerHTML = '';
    a.focus();
  });
  await page.keyboard.press('Control+c');
  await page.focus('#b');
  await page.keyboard.press('Control+v');
  await page.evaluate(() => new Promise(r => setTimeout(r, 50)));
  assert.deepEqual(await page.evaluate(() => [b.querySelector('i').textContent, b.querySelectorAll('script, [onclick], [onerror]').length, window.ran]), ['x', 0, undefined]);
};

// Enter breaks the line in an element that can't hold blocks, and splits a
// block in one that can.
export const enterInInline = async ({ page }) => {
  await page.setContent('<!doctype html><body></body>');
  const press = async (tag, style, html, at) => {
    await page.evaluate(([tag, style, html, at]) => {
      document.body.innerHTML = `<${tag} id=e contenteditable style="${style}">${html}</${tag}>after`;
      e.focus();
      let n = e;
      while (n.firstChild) n = n.firstChild;
      getSelection().collapse(n, at);
    }, [tag, style, html, at]);
    await page.keyboard.press('Enter');
    return page.evaluate(() => e.innerHTML);
  };
  assert.equal(await press('span', 'display: block', 'abcd', 2), 'ab<br>cd');
  assert.equal(await press('b', 'display: inline', 'abcd', 4), 'abcd<br><br>');
  assert.equal(await press('span', 'display: block; white-space: pre', 'abcd', 2), 'ab\ncd');
  assert.equal(await press('p', 'display: inline', '<span class="x" style="display:block">abcd</span>', 2),
    '<span class="x" style="display:block">ab</span><span class="x" style="display:block">cd</span>');
  assert.equal(await press('p', 'display: block', 'abcd', 2), 'ab<div>cd</div>');
};

// An empty line before a block goes by itself. A quotation joins the
// paragraph above it.
export const deleteNearBlocks = async ({ page }) => {
  await page.setContent('<!doctype html><div id=e contenteditable></div>');
  const run = (html, style, command) => page.evaluate(([html, style, command]) => {
    e.style.whiteSpace = style;
    e.innerHTML = html;
    e.focus();
    const walk = document.createTreeWalker(e, 4);
    let n;
    while ((n = walk.nextNode()) && !n.data.includes('|')) ;
    const at = n.data.indexOf('|');
    n.deleteData(at, 1);
    getSelection().collapse(n, at);
    document.execCommand(command);
    document.execCommand('insertText', false, 'X');
    return e.innerHTML;
  }, [html, style, command]);
  assert.equal(await run('<b>abc<br><br></b><div>|def</div>', '', 'delete'), '<b>abc<br></b><div>Xdef</div>');
  assert.equal(await run('<b><br></b><div>|def</div>', '', 'delete'), '<div>Xdef</div>');
  assert.equal(await run('abc\n\n<div>|def</div>', 'pre-wrap', 'delete'), 'abc\n<div>Xdef</div>');
  assert.equal(await run('abc\n|\n<div>def</div>', 'pre-wrap', 'forwardDelete'), 'abc\n<div>Xdef</div>');
  assert.equal(await run('<p>abc</p><blockquote>|def</blockquote>', '', 'delete'), '<p>abcXdef</p>');
  // Blanks beside a picture stay as wide as they were.
  assert.equal(await page.evaluate(() => {
    e.style.whiteSpace = '';
    e.innerHTML = 'a  b'.replace('  ', '&nbsp; ');
    getSelection().collapse(e.firstChild, 3);
    document.execCommand('insertImage', false, 'data:,');
    return e.innerHTML.replace(' src="data:,"', '');
  }), 'a&nbsp;&nbsp;<img>b');
};

// Nothing goes into an editor that isn't shown.
export const hiddenEditors = async ({ page }) => {
  await page.setContent('<!doctype html><div id=w><input id=a value=text><div id=b contenteditable>text</div></div>');
  assert.deepEqual(await page.evaluate(() => {
    const out = [];
    for (const [hide, show] of [[() => { w.style.display = 'none'; }, () => { w.style.display = ''; }], [() => { w.style.visibility = 'hidden'; }, () => { w.style.visibility = ''; }]]) for (const n of [a, b]) {
      n.focus();
      if (n === b) getSelection().collapse(b.firstChild, 1);
      hide();
      out.push(document.execCommand('insertText', false, 'x'), document.execCommand('delete'), document.queryCommandEnabled('insertText'));
      show();
      n.blur();
    }
    return [...new Set(out), a.value, b.innerHTML].join(' ');
  }), 'false text text');
  // Also when a listener hides it while a key goes down.
  for (const type of ['keypress', 'beforeinput']) {
    await page.evaluate(type => {
      a.focus();
      a.addEventListener(type, () => { w.style.display = 'none'; }, { once: true });
    }, type);
    await page.keyboard.press('q');
    assert.equal(await page.evaluate(() => { a.blur(); w.style.display = ''; return a.value; }), 'text');
  }
  assert.deepEqual(await page.evaluate(() => {
    getSelection().removeAllRanges();
    return [document.execCommand('styleWithCSS', false, 'true'), document.queryCommandState('styleWithCSS')];
  }), [true, true]);
};

// Going on by characters, the caret stops beside a table and at both ends of
// each block.
export const caretByCharacters = async ({ page }) => {
  await page.setContent('<!doctype html><div id=e><p>ab</p>\n<table><tr><td>c</table>\n<p>d</p><hr></div>');
  const walk = (from, at, way, steps) => page.evaluate(([from, at, way, steps]) => {
    const s = getSelection(), out = [];
    let n = e.querySelector(from);
    s.collapse(n.firstChild, at);
    for (let i = 0; i < steps; i++) {
      s.modify('move', way, 'character');
      n = s.focusNode;
      out.push((n.data || n.id) + s.focusOffset);
    }
    return out.join(' ');
  }, [from, at, way, steps]);
  for (const editable of [false, true]) {
    if (editable) await page.evaluate(() => { e.contentEditable = 'true'; e.focus(); });
    assert.equal(await walk('p', 1, 'forward', 7), 'ab2 e2 c0 c1 e3 d0 d1');
    assert.equal(await walk('p + table + p', 1, 'backward', 6), 'd0 e3 c1 c0 e2 ab2');
  }
};
