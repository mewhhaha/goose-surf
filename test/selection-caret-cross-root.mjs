// Regression checks for Issue #506 (F17):
// 1. Caret hit-testing / Backspace selectionchange in contenteditable.
// 2. Image caret hit-testing (LTR, RTL, block, vertical-rl, shadow DOM),
//    end-of-line drag selection, deleteFromDocument(), and contenteditable deletion,
//    plus negative controls for canvas/audio/video/svg.
// 3. Script/style text handling in Selection.toString() (light, shadow, iframe)
//    and Selection.modify() when display != none vs display == none.
// 4. Cross-root selection getComposedRanges() and legacy range updates.
// 5. #433 shadow-detachment controls in both open and closed shadow roots.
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

  // 1. Caret hit-testing and Backspace selectionchange in contenteditable.
  await page.setContent(`<!doctype html><body><div contenteditable="true" id="target"><p>wor<i id="caret">l</i>d</p></div></body>`);
  const pt163 = await page.evaluate(() => {
    window.selCount = 0;
    document.addEventListener('selectionchange', () => { ++window.selCount; });
    const r = document.querySelector('#caret').getClientRects()[0];
    return [Math.floor((r.left + r.right) / 2), Math.floor((r.top + r.bottom) / 2)];
  });
  await page.mouse.click(pt163[0], pt163[1]);
  await delay(80);
  assert.equal(await page.evaluate(() => window.selCount), 1, 'click fires selectionchange once');
  await page.keyboard.press('Backspace');
  await delay(80);
  assert.deepEqual(await page.evaluate(() => [
    document.getElementById('target').innerHTML,
    window.selCount,
  ]), ['<p>wo<i id="caret">l</i>d</p>', 2], 'single-character Backspace updates HTML and fires selectionchange');

  await page.setContent(`<!doctype html><body><div contenteditable="true" id="target"><p>wor<i id="caret">l</i>d</p></div></body>`);
  await page.mouse.click(pt163[0], pt163[1]);
  await page.keyboard.down('Shift');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.up('Shift');
  await delay(80);
  await page.evaluate(() => {
    window.selCount = 0;
    document.addEventListener('selectionchange', () => { ++window.selCount; });
  });
  await page.keyboard.press('Backspace');
  await delay(80);
  assert.deepEqual(await page.evaluate(() => [
    document.getElementById('target').innerHTML,
    window.selCount,
  ]), ['<p>w<i id="caret">l</i>d</p>', 1], 'range Backspace updates HTML and fires selectionchange');

  // 2. Image caret hit-testing (LTR, mid-line, RTL, block, vertical-rl, shadow DOM) and controls.
  const svgImg = `data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"><text>hi</text></svg>`;
  await page.setContent(`<!doctype html>
    <style>
      img { inline-size: 100px; block-size: 20px; background: orange; }
      #bi { display: block; width: 100px; height: 20px; }
      #vi { width: 20px; height: 60px; }
      #cv { display: block; }
    </style>
    <p id="p1">hello <img id="i1" src='${svgImg}'></p>
    <p id="p2">hello <img id="i2" src='${svgImg}'> world</p>
    <p id="p3" dir="rtl">hello <img id="i3" src='${svgImg}'></p>
    <div id="blk"><img id="bi" src='${svgImg}'></div>
    <div id="vert" style="writing-mode:vertical-rl;height:200px">ab<img id="vi" src='${svgImg}'></div>
    <div id="shWrap"></div>
    <div id="ctrl"><audio controls></audio><video controls></video><canvas id="cv" width="60" height="30"></canvas><svg width="40" height="40"><circle id="ci" cx="20" cy="20" r="20"/></svg></div>`);
  const imgCaret = await page.evaluate(() => {
    const shHost = document.createElement('div');
    document.getElementById('shWrap').appendChild(shHost);
    const closed = shHost.attachShadow({mode: 'closed'});
    closed.innerHTML = `<img id="si" style="width:80px;height:20px" src='data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg"/>'>`;
    const cp = (x, y, opts) => {
      const p = document.caretPositionFromPoint(x, y, opts);
      return p ? [p.offsetNode.id || p.offsetNode.nodeName, p.offset] : null;
    };
    const r = id => document.getElementById(id).getBoundingClientRect();
    const i1 = r('i1'), i2 = r('i2'), i3 = r('i3'), bi = r('bi'), vi = r('vi');
    const si = closed.getElementById('si').getBoundingClientRect();
    const audio = document.querySelector('audio'), video = document.querySelector('video');
    const controls = [audio, video, document.getElementById('cv'), document.getElementById('ci')].map(el => {
      const r = el.getBoundingClientRect();
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      const range = document.caretRangeFromPoint(x, y);
      return [cp(x, y), [range.startContainer.id, range.startOffset]];
    });
    return {
      i1: [cp(i1.left + 10, i1.top + 10), cp(i1.right - 10, i1.top + 10), cp(i1.right + 10, i1.top + 10)],
      i2: [cp(i2.left + 10, i2.top + 10), cp(i2.right - 10, i2.top + 10)],
      i3: [cp(i3.left + 10, i3.top + 10), cp(i3.right - 10, i3.top + 10), cp(i3.left - 5, i3.top + 10)],
      bi: [cp(bi.left + 10, bi.top + 10), cp(bi.right - 10, bi.top + 10), cp(bi.right + 10, bi.top + 10)],
      vi: [cp(vi.left + 10, vi.top + 10), cp(vi.left + 10, vi.bottom - 10), cp(vi.left + 10, vi.bottom + 10)],
      shadowVisible: [
        cp(si.left + 10, si.top + 10, {shadowRoots: [closed]}),
        cp(si.right - 10, si.top + 10, {shadowRoots: [closed]}),
      ],
      shadowHidden: cp(si.right - 10, si.top + 10),
      controls,
    };
  });
  assert.deepEqual(imgCaret.i1, [['p1', 1], ['p1', 2], ['p1', 2]]);
  assert.deepEqual(imgCaret.i2, [['p2', 1], ['p2', 2]]);
  assert.deepEqual(imgCaret.i3, [['p3', 2], ['p3', 1], ['p3', 2]]);
  assert.deepEqual(imgCaret.bi, [['blk', 0], ['blk', 1], ['blk', 1]]);
  assert.deepEqual(imgCaret.vi, [['vert', 1], ['vert', 2], ['vert', 2]]);
  assert.deepEqual(imgCaret.shadowVisible, [['#document-fragment', 0], ['#document-fragment', 1]]);
  assert.deepEqual(imgCaret.shadowHidden, ['shWrap', 0]);
  const controls = [['ctrl', 0], ['ctrl', 1], ['cv', 0], ['ci', 0]];
  assert.deepEqual(imgCaret.controls, controls.map(point => [point, point]));

  // Inline coordinates are relative to the transformed border box. A caret
  // query can still address a box when direct pointer selection is disabled.
  await page.setContent(`<!doctype html><body style="margin:100px"><div id="line">start<img src='${svgImg}'></div>`);
  const sides = await page.evaluate(() => {
    const line = document.getElementById('line'), img = line.lastChild;
    const offsets = (css, vertical = false) => {
      img.style.cssText = 'width:100px;height:40px;' + css;
      const r = img.getBoundingClientRect();
      return [0.2, 0.5, 0.8].map(t => {
        let x = r.left + r.width / 2, y = r.top + r.height / 2;
        if (vertical) y = r.top + t * r.height;
        else x = r.left + t * r.width;
        const p = document.caretPositionFromPoint(x, y), range = document.caretRangeFromPoint(x, y);
        return p.offsetNode === line && range.startContainer === line && range.startOffset === p.offset && p.offset;
      });
    };
    const rows = {};
    for (const css of ['border:6px solid;padding:7px;margin:12px', 'user-select:none',
      'visibility:hidden', 'pointer-events:none', 'transform:translate(50px,60px)']) rows[css] = offsets(css);
    rows.rotate = offsets('transform:rotate(90deg)', true);
    rows.mirror = offsets('transform:scale(-1,1)');
    line.style.cssText = 'height:200px;width:300px';
    for (const mode of ['vertical-rl', 'vertical-lr', 'sideways-rl', 'sideways-lr']) {
      line.style.writingMode = mode;
      rows[mode] = offsets('', true);
    }
    line.style.writingMode = 'horizontal-tb';
    img.src = 'data:image/png;base64,AAAA';
    rows.broken = offsets('');
    img.alt = 'altText';
    rows.alt = offsets('');
    rows.block = offsets('display:block');
    const root = line.attachShadow({mode:'open'});
    root.innerHTML = '<div><slot></slot></div>';
    const r = img.getBoundingClientRect();
    const p = document.caretPositionFromPoint(r.right + 10, r.top + 10, {shadowRoots:[root]});
    rows.slot = [p.offsetNode === line, p.offset];
    return rows;
  });
  assert.deepEqual(sides.slot, [true, 2]);
  delete sides.slot;
  for (const [name, offsets] of Object.entries(sides)) {
    let want = [1, 1, 2];
    if (name === 'sideways-lr' || name === 'mirror') want = [2, 1, 1];
    assert.deepEqual(offsets, want, name);
  }

  await page.setContent(`<!doctype html><style>input,textarea,iframe,svg{display:block;font:16px/20px monospace;border:0;padding:0}</style>
    <input value="abcde"><textarea>abcde</textarea><iframe></iframe>
    <svg width="100" height="40"><title>svgHidden</title><image width="100" height="40" href='${svgImg}'/></svg>`);
  assert.deepEqual(await page.evaluate(() => {
    const rows = [];
    for (const name of ['input', 'textarea', 'iframe', 'image']) {
      const el = document.querySelector(name), r = el.getBoundingClientRect();
      const p = document.caretPositionFromPoint(r.left + 20, r.top + 10);
      const range = document.caretRangeFromPoint(r.left + 20, r.top + 10);
      rows.push([p.offsetNode === el, p.offset, range.startContainer === el, range.startOffset]);
    }
    getSelection().selectAllChildren(document.body);
    return [rows, String(getSelection()).includes('svgHidden'), window.find('svgHidden')];
  }), [[[true, 2, true, 0], [true, 2, true, 0], [true, 0, true, 0], [true, 0, true, 0]], false, false]);

  // 2b. End-of-line image drag selection + deleteFromDocument() (matches select-end-of-line-image.tentative.html).
  await page.setContent(`<!doctype html>
    <style>img { inline-size: 100px; block-size: 20px; background: orange; }</style>
    <body>You shouldn't see an orange image at the end of this line <img id="target" src='${svgImg}'></body>`);
  const eol = await page.evaluate(() => {
    const r = document.getElementById('target').getBoundingClientRect();
    const cx = Math.floor((r.left + r.right) / 2);
    const cy = Math.floor((r.top + r.bottom) / 2);
    return {x1: cx, y1: cy + 10, x2: cx + 75, y2: cy + 10};
  });
  await page.mouse.move(eol.x1, eol.y1);
  await page.mouse.down();
  await page.mouse.move(eol.x2, eol.y2);
  await page.mouse.up();
  assert.equal(await page.evaluate(() => {
    window.getSelection().deleteFromDocument();
    return document.getElementById('target');
  }), null, 'end-of-line image should be selected and deleted');

  // 2c. Drag from preceding text past an end-of-line image + contenteditable Backspace after image.
  await page.setContent(`<!doctype html>
    <style>img { inline-size: 80px; block-size: 20px; }</style>
    <p id="p">prefix <img id="eolImg" src='${svgImg}'></p>
    <div id="ed" contenteditable="true">hi <img id="edImg" src='${svgImg}'></div>`);
  const dragText = await page.evaluate(() => {
    const p = document.getElementById('p').getBoundingClientRect();
    const r = document.getElementById('eolImg').getBoundingClientRect();
    return {x1: p.left + 8, y: r.top + r.height / 2, x2: r.right + 12};
  });
  await page.mouse.move(dragText.x1, dragText.y);
  await page.mouse.down();
  await page.mouse.move(dragText.x2, dragText.y);
  await page.mouse.up();
  assert.equal(await page.evaluate(() => getSelection().containsNode(document.getElementById('eolImg'))), true);

  const afterEdImg = await page.evaluate(() => {
    const r = document.getElementById('edImg').getBoundingClientRect();
    return {x: r.right + 10, y: r.top + r.height / 2};
  });
  await page.mouse.click(afterEdImg.x, afterEdImg.y);
  await page.keyboard.press('Backspace');
  assert.equal(await page.evaluate(() => document.getElementById('edImg')), null,
    'clicking past end-of-line image in contenteditable and pressing Backspace deletes it');

  // 3. Script and style elements in Selection.toString() (light, shadow, iframe) and Selection.modify().
  await page.setContent(`<!doctype html>
    <div id="p1"><style style="display:none">#hidden{}</style><style class="shown">#p1 > style.shown{display:block}</style><script>function hiddenFn(){}</script><script style="display:block">function shownFn(){}</script><pre>PASS</pre></div>
    <div id="mod">ab<style>/*none*/</style><style style="display:inline">cd</style><script>/*none*/</script><script style="display:block">ef</script>gh</div>
    <div id="shHost"></div>
    <iframe id="fr" srcdoc="<div id=d>hi<style>body{}</style><style style='display:inline'>CSS</style><script>var a=1</script><script style='display:inline'>JS</script>bye</div>"></iframe>`);
  await delay(100);
  const styleScript = await page.evaluate(() => {
    const s = getSelection();
    const selectText = (el, contents = false) => {
      s.removeAllRanges();
      const r = document.createRange();
      if (contents) r.selectNodeContents(el); else r.selectNode(el);
      s.addRange(r);
      return s.toString().replace(/\r\n/g, '\n');
    };
    const light = selectText(document.getElementById('p1'));

    const host = document.getElementById('shHost');
    const sr = host.attachShadow({mode: 'open'});
    sr.innerHTML = '<div id="sd">hi<style>body{}</style><style style="display:inline">CSS</style><script>var x=1</script><script style="display:inline">JS</script>bye</div>';
    const shadow = selectText(sr.getElementById('sd'), true);

    const fd = document.getElementById('fr').contentDocument;
    const fs = document.getElementById('fr').contentWindow.getSelection();
    fs.removeAllRanges();
    const fr = fd.createRange();
    fr.selectNodeContents(fd.getElementById('d'));
    fs.addRange(fr);
    const iframe = fs.toString();

    const mod = document.getElementById('mod');
    const shownStyle = mod.querySelectorAll('style')[1];
    const shownScript = mod.querySelectorAll('script')[1];
    s.collapse(shownStyle.firstChild, 0);
    s.modify('extend', 'forward', 'character');
    const modStyle = [s.focusNode === shownStyle.firstChild, s.focusOffset, s.toString()];
    s.collapse(shownScript.firstChild, 0);
    s.modify('extend', 'forward', 'character');
    const modScript = [s.focusNode === shownScript.firstChild, s.focusOffset, s.toString()];
    s.collapse(mod.firstChild, 1);
    s.modify('move', 'forward', 'character');
    s.modify('move', 'forward', 'character');
    const stepIntoStyle = [s.anchorNode?.nodeValue, s.anchorOffset];
    return {light, shadow, iframe, modStyle, modScript, stepIntoStyle};
  });
  assert.equal(styleScript.light, '#p1 > style.shown{display:block}\nfunction shownFn(){}\nPASS');
  assert.equal(styleScript.shadow, 'hiCSSJSbye');
  assert.equal(styleScript.iframe, 'hiCSSJSbye');
  assert.deepEqual(styleScript.modStyle, [true, 1, 'c']);
  assert.deepEqual(styleScript.modScript, [true, 1, 'e']);
  assert.deepEqual(styleScript.stepIntoStyle, ['cd', 1]);

  // Rendered text uses the same visibility and block boundaries in all three trees.
  await page.setContent('<!doctype html><head><title>TitleNeedle</title></head><body><div></div><aside></aside><iframe srcdoc="<div></div>"></iframe>');
  await delay(100);
  const rendered = await page.evaluate(() => {
    const s = getSelection(), title = document.querySelector('title');
    const read = (el, doc) => {
      const sel = doc.defaultView.getSelection();
      sel.selectAllChildren(el);
      return String(sel);
    };
    const step = (doc, text) => {
      const sel = doc.defaultView.getSelection();
      sel.collapse(text, 0);
      sel.modify('extend', 'forward', 'character');
      const r = doc.createRange();
      r.setStart(text, 1);
      r.collapse(true);
      r.expand('word');
      return [String(sel), String(r)];
    };
    const head = () => {
      s.removeAllRanges();
      return [window.find('TitleNeedle'), read(document.head, document), ...step(document, title.firstChild)];
    };
    const hidden = head();
    document.head.style.display = title.style.display = 'block';
    const visible = head();
    const check = (el, doc) => {
      el.innerHTML = '<style>cssHidden</style><script type="text/plain">jsHidden</script>' +
        '<style style="display:block">cssVisible</style><script type="text/plain" style="display:inline">jsVisible</script>' +
        '<span style="visibility:hidden">H</span><span style="visibility:collapse">C</span>' +
        '<div style="content-visibility:hidden">V</div><span style="user-select:none">U<i style="user-select:text">T</i></span>';
      return [read(el, doc), el.innerText, ...step(doc, el.children[2].firstChild),
        ...step(doc, el.children[3].firstChild), ...step(doc, el.children[4].firstChild)];
    };
    const find = doc => ['cssHidden', 'jsHidden', 'cssVisible', 'jsVisible'].map(term => {
      doc.defaultView.getSelection().removeAllRanges();
      return doc.defaultView.find(term);
    });
    const main = check(document.querySelector('div'), document);
    const frame = document.querySelector('iframe').contentDocument;
    const child = check(frame.querySelector('div'), frame);
    const host = document.querySelector('aside'), root = host.attachShadow({mode:'closed'});
    root.innerHTML = '<div></div>';
    const shadow = check(root.firstChild, document);
    host.innerHTML = 'left<style>never</style><span>right</span>';
    root.innerHTML = 'direct<slot>fallback</slot>';
    const direct = step(document, root.firstChild);
    const slotted = read(host, document);
    const whole = read(document.body, document);
    const manual = document.body.appendChild(document.createElement('div'));
    manual.innerHTML = '<span>A</span><span>B</span>';
    const slots = manual.attachShadow({mode:'closed', slotAssignment:'manual'});
    slots.innerHTML = '<slot>fallback</slot>';
    slots.firstChild.assign(manual.lastChild, manual.firstChild);
    const assigned = read(manual, document);
    const contains = [s.containsNode(manual.firstChild)];
    s.selectAllChildren(slots.firstChild);
    contains.push(s.containsNode(slots.firstChild.firstChild));
    slots.firstChild.assign();
    const fallback = read(slots, document);
    contains.push(s.containsNode(slots.firstChild.firstChild));
    s.selectAllChildren(manual);
    contains.push(s.containsNode(manual.firstChild), s.containsNode(manual.firstChild.firstChild, true),
      s.getRangeAt(0).comparePoint(manual.firstChild.firstChild, 0));
    return {hidden, visible, main, child, shadow, direct, slotted, whole, assigned, fallback, contains, search:find(document), frameSearch:find(frame)};
  });
  assert.deepEqual(rendered.hidden, [false, '', '', '']);
  assert.deepEqual(rendered.visible, [true, 'TitleNeedle', 'T', 'TitleNeedle']);
  for (const tree of ['main', 'child', 'shadow']) {
    assert.deepEqual(rendered[tree], ['cssVisible\njsVisibleT', 'cssVisible\njsVisibleUT', 'c', 'cssVisible', 'j', 'jsVisible', '', ''], tree);
  }
  assert.deepEqual(rendered.direct, ['d', 'direct']);
  assert.equal(rendered.slotted, 'leftright');
  assert.equal(rendered.assigned, 'BA');
  assert.equal(rendered.fallback, 'fallback');
  assert.deepEqual(rendered.contains, [true, false, true, false, false, 0]);
  assert.equal(rendered.whole, 'cssVisible\njsVisibleT\ndirectleftright');
  for (const key of ['search', 'frameSearch']) assert.deepEqual(rendered[key], [false, false, true, true]);

  // 4. Cross-root selection behavior & live Range updates.
  await page.setContent(`<!doctype html>
    <div id="light">Start outside shadow DOM</div>
    <div id="outerHost">outerHost<template shadowrootmode="open"><slot></slot><div id="innerHost">innerHost<template shadowrootmode="open"><slot></slot></template></div></template></div>
    <div id="lightEnd">End outside shadow DOM</div>`);
  const crossRoot = await page.evaluate(() => {
    const sel = getSelection();
    const light = document.getElementById('light');
    const lightEnd = document.getElementById('lightEnd');
    const outerRoot = document.getElementById('outerHost').shadowRoot;
    const innerHost = outerRoot.getElementById('innerHost');
    const innerRoot = innerHost.shadowRoot;

    // Cross-root setBaseAndExtent preserves composed endpoints while collapsing legacy range.
    sel.setBaseAndExtent(light.firstChild, 10, innerHost.firstChild, 5);
    const comp = sel.getComposedRanges({shadowRoots: [outerRoot, innerRoot]})[0];
    const hidden = sel.getComposedRanges()[0];
    const legacy = sel.getRangeAt(0);
    const crossState = [
      sel.isCollapsed,
      legacy.collapsed,
      legacy.startContainer === innerHost.firstChild,
      legacy.startOffset,
      comp.startContainer === light.firstChild,
      comp.startOffset,
      comp.endContainer === innerHost.firstChild,
      comp.endOffset,
      hidden.startContainer === light.firstChild,
      hidden.endContainer === document.body,
    ];

    // Modifying live range to a disconnected node clears both legacy and composed selection.
    sel.setBaseAndExtent(light.firstChild, 10, lightEnd.firstChild, 20);
    const live = sel.getRangeAt(0);
    const loose = document.createElement('span');
    live.setStart(loose, 0);
    let threw = '';
    try { sel.getRangeAt(0); } catch (e) { threw = e.name; }
    const disconnectedState = [
      live.collapsed,
      live.startContainer === loose,
      sel.isCollapsed,
      sel.anchorNode,
      threw,
      sel.getComposedRanges({shadowRoots: [outerRoot, innerRoot]}).length,
    ];
    return {crossState, disconnectedState};
  });
  assert.deepEqual(crossRoot.crossState, [true, true, true, 5, true, 10, true, 5, true, true]);
  assert.deepEqual(crossRoot.disconnectedState, [true, true, true, null, 'IndexSizeError', 0]);

  // 5. #433 shadow-detachment controls in open and closed shadow roots.
  await page.setContent(`<!doctype html><body><div id="container"></div><div id="other"></div></body>`);
  const detachResults = await page.evaluate(() => {
    const container = document.getElementById('container');
    const other = document.getElementById('other');
    const out = [];
    for (const mode of ['open', 'closed']) {
      const runCase = mutate => {
        container.textContent = '';
        const host = document.createElement('div');
        const root = host.attachShadow({mode});
        root.innerHTML = '<div id="in-shadow">ABC</div>';
        const wrapper = document.createElement('div');
        wrapper.appendChild(host);
        container.appendChild(wrapper);
        const text = root.firstChild.firstChild;
        getSelection().collapse(text, 2);
        const held = getSelection().getRangeAt(0);
        mutate(wrapper, host);
        return [
          held.startContainer === text,
          held.startOffset,
          getSelection().rangeCount,
        ];
      };
      const removedHost = runCase((_w, h) => h.remove());
      const removedWrapper = runCase(w => w.remove());
      const replacedWith = runCase((_w, h) => h.replaceWith(h));
      const replacedChild = runCase((w, h) => w.replaceChild(h, h));

      // Atomic moveBefore retains the collapsed shadow caret.
      container.textContent = '';
      other.textContent = '';
      const mover = document.createElement('div');
      const mRoot = mover.attachShadow({mode});
      mRoot.innerHTML = '<div>ABC</div>';
      container.appendChild(mover);
      const mText = mRoot.firstChild.firstChild;
      getSelection().collapse(mText, 2);
      other.moveBefore(mover, null);
      const atomicMove = [getSelection().rangeCount, getSelection().anchorNode === mText, getSelection().anchorOffset];

      // Expanded composed selection contracts on host removal.
      container.textContent = 'a';
      const expHost = document.createElement('div');
      const expRoot = expHost.attachShadow({mode});
      expRoot.textContent = 'hello, world';
      container.appendChild(expHost);
      container.append('b');
      getSelection().setBaseAndExtent(expRoot.firstChild, 7, container, 2);
      expHost.remove();
      const afterExp = getSelection().getComposedRanges({shadowRoots: [expRoot]})[0];
      const expandedContract = [afterExp.startContainer === container, afterExp.startOffset, afterExp.endContainer === container, afterExp.endOffset];

      out.push({mode, removedHost, removedWrapper, replacedWith, replacedChild, atomicMove, expandedContract});
    }
    return out;
  });
  for (const row of detachResults) {
    assert.deepEqual(row.removedHost, [true, 2, 0], `${row.mode} host.remove()`);
    assert.deepEqual(row.removedWrapper, [true, 2, 0], `${row.mode} wrapper.remove()`);
    assert.deepEqual(row.replacedWith, [true, 2, 0], `${row.mode} host.replaceWith(host)`);
    assert.deepEqual(row.replacedChild, [true, 2, 0], `${row.mode} replaceChild(host, host)`);
    assert.deepEqual(row.atomicMove, [1, true, 2], `${row.mode} moveBefore retains caret`);
    assert.deepEqual(row.expandedContract, [true, 1, true, 1], `${row.mode} expanded composed selection contracts`);
  }

  await browser.close();
  console.log('ok');
} finally {
  host.kill();
  await exited;
}
