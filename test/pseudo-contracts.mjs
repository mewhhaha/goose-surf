// Highlights, list markers, first letters, and events on pseudo-elements.
import assert from 'node:assert/strict';
import { colors } from '../tools/reference-png.mjs';

const shown = async (page, width, height) => {
  const shot = colors(await page.screenshot(), width, height);
  // The colours in a part of the picture, with how many pixels have each.
  return (x, y, w, h) => {
    const all = {};
    for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) { const at = (j * width + i) * 3, k = shot.subarray(at, at + 3).join(); all[k] = (all[k] ?? 0) + 1; }
    return all;
  };
};
const BOX = 'body{margin:0;background:white}div{font:40px/50px "Liberation Sans";white-space:nowrap}';

// The later and the higher highlight wins, each part in its own colours.
export const highlightLayers = async ({ page }) => {
  await page.setViewportSize({ width: 200, height: 100 });
  await page.setContent(`<!doctype html><style>${BOX}::highlight(a){background:lime;color:blue}::highlight(b){background:red}::selection{background:yellow;color:black}</style><div>HHHHHH</div>`);
  await page.evaluate(() => {
    const t = document.querySelector('div').firstChild, r = (a, b) => { const r = document.createRange(); r.setStart(t, a); r.setEnd(t, b); return r; };
    CSS.highlights.set('a', new Highlight(r(0, 3))); CSS.highlights.set('b', new Highlight(r(2, 4)));
    getSelection().setBaseAndExtent(t, 5, t, 6);
  });
  const at = await shown(page, 200, 100), w = await page.evaluate(() => { const r = document.createRange(); r.selectNodeContents(document.querySelector('div')); return r.getBoundingClientRect().width / 6; });
  const cell = i => at(Math.ceil(w * i) + 1, 0, Math.floor(w) - 2, 50);
  assert.ok(cell(0)['0,255,0'] > 300 && cell(0)['0,0,255'] > 50);
  assert.ok(cell(2)['255,0,0'] > 300 && cell(2)['0,0,255'] > 50 && !cell(2)['0,255,0']);
  assert.ok(cell(3)['255,0,0'] > 300 && cell(3)['0,0,0'] > 50);
  assert.ok(cell(4)['255,255,255'] > 300 && !cell(4)['255,0,0']);
  assert.ok(cell(5)['255,255,0'] > 300 && cell(5)['0,0,0'] > 50);
};
// Outside markers are before the line, along it, and turned with its text.
export const listMarkerPlaces = async ({ page }) => {
  await page.setViewportSize({ width: 300, height: 200 });
  const seen = async (style, dir = 'ltr') => {
    await page.setContent(`<!doctype html><style>body{margin:0;background:white}ul{position:absolute;left:100px;top:80px;margin:0;padding:0;font:20px/40px "Liberation Sans";width:100px;height:40px;${style}}::marker{color:red;content:"MM"}</style><ul dir=${dir}><li>x</ul>`);
    const at = await shown(page, 300, 200), red = o => Object.keys(o).some(k => { const [r, g] = k.split(',').map(Number); return r > 200 && g < 120; });
    return [red(at(0, 80, 100, 40)), red(at(200, 80, 100, 40)), red(at(0, 0, 300, 80)), red(at(0, 120, 300, 80))].map(Number).join('');
  };
  assert.equal(await seen(''), '1000');
  assert.equal(await seen('', 'rtl'), '0100');
  assert.equal(await seen('writing-mode:vertical-rl'), '0010');
  assert.equal(await seen('writing-mode:vertical-lr'), '0010');
  assert.equal(await seen('writing-mode:sideways-lr'), '0001');
  assert.equal(await seen('writing-mode:vertical-rl', 'rtl'), '0001');
};
export const firstLetters = async ({ page }) => {
  const size = await (async () => {
    await page.setContent('<!doctype html><style>p{font:20px "Liberation Sans";margin:0;width:max-content}p::first-letter{letter-spacing:100px}</style>' +
      ['abc', '"abc', '(“a”) b', 'e\u0301b', ' - ab', '— ab', '\nab'].map(t => `<p>${t}</p>`).join('') + '<pre style="font:20px serif;margin:0"><p style="white-space:pre">\nab</p></pre>');
    return page.evaluate(() => [...document.querySelectorAll('p')].map(p => {
      const plain = p.cloneNode(true); plain.style.cssText = 'letter-spacing:0;display:inline-block'; plain.className = 'plain';
      const s = document.createElement('style'); s.textContent = '.plain::first-letter{letter-spacing:0!important}'; document.head.append(s); document.body.append(plain);
      const more = p.getBoundingClientRect().width - plain.getBoundingClientRect().width; plain.remove(); s.remove();
      return Math.round(more / 100);
    }));
  })();
  // How many characters are in the first letter: marks add none.
  assert.deepEqual(size, [1, 2, 5, 1, 3, 3, 1, 0]);
};
const listen = () => {
  window.heard = [];
  for (const type of ['click', 'focusin', 'focusout', 'keydown', 'animationstart', 'mouseover'])
    document.addEventListener(type, e => heard.push([type, e.target.id, e.pseudoTarget?.selectorText ?? '-', e.relatedTarget?.id].join(' ').trim()), true);
};
// Events are for the element, and say which of its pseudo-elements it was.
export const pseudoEventTargets = async ({ page }) => {
  await page.setContent(`<!doctype html><style>body{margin:0}#a{padding:20px;width:100px;height:20px}#a::before{content:"";display:block;width:50px;height:20px}
    #d::backdrop{background:red}#d{margin:auto;padding:0;width:50px;height:50px}</style><div id=a></div><dialog id=d></dialog><div id=h></div>`);
  await page.evaluate(listen);
  await page.evaluate(() => { const r = h.attachShadow({ mode: 'open' }); r.innerHTML = '<style>p{margin:0}p::before{content:"";display:block;width:50px;height:20px}</style><p id=in></p>'; r.firstElementChild.nextElementSibling.addEventListener('click', e => { window.inner = e; heard.push('in ' + e.pseudoTarget?.type); }); });
  await page.mouse.click(30, 30);
  await page.mouse.click(90, 30);
  await page.mouse.click(10, 70);
  assert.deepEqual(await page.evaluate(() => heard.splice(0).filter(x => !x.startsWith('mouseover'))), ['click a ::before', 'click a -', 'click h -', 'in ::before']);
  assert.equal(await page.evaluate(() => inner.pseudoTarget), null);
  await page.evaluate(() => { d.showModal(); heard.length = 0; });
  await page.mouse.click(5, 5);
  assert.ok((await page.evaluate(() => heard)).includes('click d ::backdrop'));
  assert.deepEqual(await page.evaluate(() => ['::before', ':after', '::marker', '::Scroll-Button( Up )', '::view-transition-new(x)', 'before', ':marker', '::first-line', '::scroll-button(*)'].map(t => a.pseudo(t)?.selectorText ?? null)),
    ['::before', '::after', '::marker', '::scroll-button(up)', '::view-transition-new(x)', null, null, null, null]);
  assert.deepEqual(await page.evaluate(() => [a.pseudo('::before') === a.pseudo('::BEFORE'), a.pseudo('::before').pseudo('::marker').parent === a.pseudo('::before'), a.pseudo('::view-transition-old(x)').parent.parent === a.pseudo('::view-transition').pseudo('::view-transition-group(x)'), a.pseudo('::view-transition-group(x)').pseudo('::view-transition-old(y)')]), [true, true, true, null]);
};
// The focus of a scroll marker, told at the element it is for.
export const markerFocus = async ({ page }) => {
  await page.setContent(`<!doctype html><style>body{margin:0}@keyframes k{to{opacity:.5}}#s{scroll-marker-group:before links;overflow:scroll;width:200px;height:200px}#s.t{scroll-marker-group:before tabs}
    #s::scroll-marker-group{display:block;height:20px}.i{height:200px}.i::scroll-marker{content:"";display:inline-block;width:20px;height:20px;background:red}#a::scroll-marker{animation:k 1ms}</style><div id=s><div class=i id=a></div><div class=i id=b><button id=c>c</button></div></div>`);
  await page.evaluate(listen);
  const did = async f => { await f(); return page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(heard.splice(0).filter(x => !/^(mouseover|animation)/.test(x))))))); };
  assert.deepEqual(await did(() => page.mouse.click(30, 10)), ['focusin b ::scroll-marker', 'click b ::scroll-marker', 'focusout b ::scroll-marker']);
  assert.deepEqual(await did(() => page.keyboard.press('Tab')), ['keydown  -', 'focusin c -']);
  assert.deepEqual(await did(() => page.keyboard.press('Shift+Tab')), ['keydown c -', 'keydown c -', 'focusout c - b', 'focusin b ::scroll-marker c']);
  await did(() => page.evaluate(() => { document.activeElement.blur(); s.className = 't'; s.scrollTop = 0; }));
  assert.deepEqual(await did(() => page.mouse.click(10, 10)), ['focusin a ::scroll-marker', 'click a ::scroll-marker']);
  assert.deepEqual(await did(() => page.keyboard.press('ArrowRight')), ['keydown a ::scroll-marker', 'focusout a ::scroll-marker b', 'focusin b ::scroll-marker a']);
  assert.deepEqual(await did(() => page.evaluate(() => { s.scrollTop = 0; })), ['focusout b ::scroll-marker a', 'focusin a ::scroll-marker b']);
};
export const pseudoBoxes = async ({ page }) => {
  await page.setContent(`<!doctype html><style>body{margin:0}#a{position:absolute;left:10px;top:10px}#a::before{content:"";display:block;width:50px;height:30px;padding:5px;border:2px solid;margin:3px}
    #b{position:absolute;left:100px;top:0;margin:0;font:20px/40px "Liberation Sans";list-style:decimal}</style><div id=a>x</div><li id=b>x</li>`);
  assert.deepEqual(await page.evaluate(() => ['margin', 'border', 'padding', 'content'].map(box => { const r = a.pseudo('::before').getBoxQuads({ box })[0].getBounds(); return [r.x, r.y, r.width, r.height]; })),
    [[10, 10, 70, 50], [13, 13, 64, 44], [15, 15, 60, 40], [20, 20, 50, 30]]);
  assert.deepEqual(await page.evaluate(() => [a.pseudo('::after').getBoxQuads().length, (r => r.right <= 100 && r.width > 10)(b.pseudo('::marker').getBoxQuads()[0].getBounds())]), [0, true]);
};
