// Boxes: values and their units, alignment, flexbox, how far things scroll,
// what filters take in, and how edges are painted.
import assert from 'node:assert/strict';
import { colors } from '../tools/reference-png.mjs';

// The colour of single pixels in the picture of a page.
const pixels = async (page, width, height, at) => {
  const shot = colors(await page.screenshot({ clip: { x: 0, y: 0, width, height } }), width, height);
  return at.map(([x, y]) => [...shot.subarray((y * width + x) * 3, (y * width + x) * 3 + 3)].join());
};
const sizes = (page, selector) => page.evaluate(s => [...document.querySelectorAll(s)].map(n => { const r = n.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round).join(); }), selector);
const scrolls = (page, selector) => page.evaluate(s => [...document.querySelectorAll(s)].map(n => `${n.scrollWidth},${n.scrollHeight}`), selector);

// The units of the page's writing mode, and what counts siblings.
export const boxUnits = async ({ page }) => {
  await page.setContent(`<!doctype html><style>body{margin:0}div{height:1vb;width:1vi}i{display:block;height:5px;width:calc(10px * sibling-index() + 1px * sibling-count())}</style>
    <div></div><section><i></i><i></i><i></i></section>`);
  const [w, h] = await page.evaluate(() => [innerWidth, innerHeight]);
  assert.deepEqual(await sizes(page, 'div'), [`0,0,${Math.round(w / 100)},${Math.round(h / 100)}`]);
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('i')].map(n => n.offsetWidth)), [13, 23, 33]);
};
// A block can be aligned across its container, and its auto margins win.
export const justifiedBlocks = async ({ page }) => {
  await page.setContent(`<!doctype html><style>body{margin:0}section{width:200px}section>div{width:50px;height:10px}</style>
    <section><div style="justify-self:center"></div><div style="justify-self:end"></div><div style="justify-self:end;margin-right:auto"></div><div style="justify-self:left"></div></section>
    <section dir=rtl><div style="justify-self:end"></div><div style="justify-self:right"></div></section>`);
  assert.deepEqual(await sizes(page, 'section>div'), ['75,0,50,10', '150,10,50,10', '0,20,50,10', '0,30,50,10', '0,40,50,10', '150,50,50,10']);
};
// Flexible boxes: a column whose height is limited, line breaks, auto margins.
export const flexItems = async ({ page }) => {
  await page.setContent(`<!doctype html><style>body{margin:0;font:10px/10px Ahem,monospace}section{display:flex;width:200px}</style>
    <section style="flex-direction:column;max-height:50px"><div style="flex:1 1 40px;min-height:0"></div><div style="flex:1 1 60px;min-height:0"></div></section>
    <section style="height:20px"><div style="width:40px;margin-left:auto;height:20px" id=auto></div><br><div style="width:10px;height:20px"></div></section>
    <section style="height:100px;width:100px"><svg style="flex-grow:1"></svg></section>`);
  assert.deepEqual(await sizes(page, 'section>div,section>svg'), ['0,0,200,20', '0,20,200,30', '150,50,40,20', '190,50,10,20', '0,70,100,100']);
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('#auto')).marginLeft), '150px');
};
// How far a box scrolls: with the margins of what is in the flow, not to
// what is empty or before its start, and as far as a clip lets something out.
export const scrollExtents = async ({ page }) => {
  await page.setContent(`<!doctype html><style>body{margin:0}section{width:100px;height:100px;overflow:auto;scrollbar-width:none;position:relative}</style>
    <section style="padding:10px;box-sizing:border-box"><div style="width:150px;height:200px;margin:0 7px 5px 0"></div></section>
    <section><div style="height:100px;margin-bottom:30px"></div><div style="margin-bottom:100px"><div style="margin-top:-20px"></div></div></section>
    <section><div style="position:absolute;left:300px;top:20px;width:0;height:10px"></div><div style="position:absolute;left:-50px;top:-50px;width:20px;height:20px"></div></section>
    <section><div style="width:50px;height:50px;transform:translate(100px,150px)"></div></section>
    <section dir=rtl><div style="width:150px;height:10px"></div></section>
    <section><div style="width:100px;height:100px;overflow:clip;overflow-clip-margin:5px"><div style="width:300px;height:300px"></div></div></section>`);
  assert.deepEqual(await scrolls(page, 'section'), ['177,225', '100,180', '100,100', '150,200', '150,100', '105,105']);
};
// Only the first body gives its overflow to the page.
export const secondBody = async ({ page }) => {
  await page.setContent('<!doctype html><body style="margin:0">');
  assert.deepEqual(await page.evaluate(() => {
    const more = document.createElement('body');
    more.style.cssText = 'margin:0;width:50px;height:50px;overflow:hidden';
    more.innerHTML = '<div style="width:300px;height:300px"></div>';
    document.documentElement.append(more);
    return [more.scrollHeight, document.elementFromPoint(100, 100) === more.firstChild];
  }), [300, false]);
};
// The corners that a scroller cuts off don't take the pointer.
export const roundedHits = async ({ page }) => {
  await page.setContent(`<!doctype html><style>body{margin:0}</style>
    <section style="width:100px;height:100px;overflow:hidden;border-radius:50px"><div style="width:200px;height:200px"></div></section>`);
  assert.deepEqual(await page.evaluate(() => [[5, 5], [50, 5], [95, 95], [50, 50]].map(([x, y]) => document.elementFromPoint(x, y).localName)), ['html', 'div', 'html', 'div'].map(n => n === 'html' ? 'body' : n));
};
// A picture is cut at its content box unless the page wants to see it all.
export const picturesOutside = async ({ page }) => {
  await page.setContent(`<!doctype html><style>body{margin:0}canvas{position:absolute;top:0;width:10px;height:20px;object-fit:none;object-position:0 0}</style>
    <canvas width=30 height=20 style="left:0"></canvas><canvas width=30 height=20 style="left:50px;overflow:visible;border-radius:50%"></canvas><canvas width=30 height=20 style="left:100px;overflow-clip-margin:content-box 5px"></canvas>`);
  await page.evaluate(() => { for (const c of document.querySelectorAll('canvas')) { const x = c.getContext('2d'); x.fillStyle = '#0000ff'; x.fillRect(0, 0, 30, 20); } });
  assert.deepEqual(await pixels(page, 160, 40, [[5, 10], [15, 10], [51, 1], [75, 10], [112, 10], [120, 10]]),
    ['0,0,255', '255,255,255', '0,0,255', '0,0,255', '0,0,255', '255,255,255']);
  assert.deepEqual(await page.evaluate(() => { const s = getComputedStyle(document.querySelector('canvas')); return [s.overflow, s.overflowClipMargin]; }), ['clip', 'content-box']);
};
// The arrow keys scroll what was last clicked, or what is left around it.
export const keysAfterClick = async ({ page }) => {
  await page.setContent(`<!doctype html><section style="height:100px;overflow:auto"><p id=p style="margin:0">text</p><div style="height:900px"></div></section><div style="height:3000px"></div>`);
  await page.click('#p');
  await page.evaluate(() => { document.querySelector('#p').remove(); });
  await page.keyboard.press('ArrowDown');
  await page.waitForFunction(() => document.querySelector('section').scrollTop > 0);
  assert.equal(await page.evaluate(() => scrollY), 0);
};
// Backgrounds: in the border only, and scrolling along with the contents.
export const backgroundAreas = async ({ page }) => {
  await page.setContent(`<!doctype html><style>body{margin:0}div{position:absolute;top:0;width:20px;height:20px}</style>
    <div style="left:0;border:10px solid transparent;background:border-area linear-gradient(#00f,#00f)"></div>
    <div style="left:50px;width:40px;height:40px;overflow:auto;scrollbar-width:none;background:linear-gradient(#f00 40px,#0f0 0) local" id=s><p style="height:80px;margin:0"></p></div>`);
  await page.evaluate(() => { document.querySelector('#s').scrollTop = 40; });
  assert.deepEqual(await pixels(page, 100, 40, [[5, 20], [20, 20], [70, 20]]), ['0,0,255', '255,255,255', '0,255,0']);
};
// Ticks, carets and outlines in the colours that the page asks for.
export const accentAndCaret = async ({ page }) => {
  await page.setContent(`<!doctype html><style>body{margin:0}</style><div id=d style="accent-color:rgb(1,2,3);color:accentcolor"></div>
    <div id=o style="position:absolute;left:30px;top:30px;width:20px;height:20px;outline:5px solid #00f;outline-offset:-5px"></div>`);
  assert.deepEqual(await page.evaluate(() => [CSS.supports('caret-shape', 'block'), CSS.supports('color', 'AccentColor'), getComputedStyle(document.querySelector('#d')).accentColor]), [true, true, 'rgb(1, 2, 3)']);
  assert.deepEqual(await pixels(page, 60, 60, [[32, 40], [40, 40], [28, 40]]), ['0,0,255', '255,255,255', '255,255,255']);
};
// A filter can take in an element of the page, and a backdrop filter what is
// behind a box that is moved or scaled.
export const filterInputs = async ({ page }) => {
  await page.setContent(`<!doctype html><style>body{margin:0;background:#fff}div{position:absolute}</style>
    <svg width=0 height=0 style="position:absolute"><defs><rect id=r width=20 height=20 fill="#00f"/></defs>
      <filter id=f x=0 y=0 width=1 height=1 color-interpolation-filters=sRGB><feImage href="#r" /></filter></svg>
    <div style="left:0;top:0;width:20px;height:20px;background:#f00;filter:url(#f)"></div>
    <div style="left:50px;top:0;width:40px;height:40px;background:#f00"></div>
    <div style="left:60px;top:10px;width:10px;height:10px;transform-origin:0 0;transform:scale(2);backdrop-filter:invert(1)"></div>`);
  assert.deepEqual(await pixels(page, 100, 40, [[10, 10], [70, 20], [55, 5]]), ['0,0,255', '0,255,255', '255,0,0']);
};
// A calculation may mix percentages with what they are of, and hold fr units.
export const mixedCalc = async ({ page }) => {
  await page.setContent('<!doctype html><style>body{margin:0;width:200px;font-size:10px}div{width:50px;height:5px}</style><div></div><audio>x</audio>');
  assert.deepEqual(await page.evaluate(() => {
    const n = document.querySelector('div');
    return ['calc(1px * pow(50% / 1px, 1))', 'calc(4px / round(100% / 25px))', 'calc((10% * 1%) / 1px)', 'calc(3px * 2deg / 1deg)',
      'calc((1% * 1deg) / 1px)', 'calc((1% * 1% * 1%) / 1px)', 'calc(1px * 1px)', 'calc(1px + 1deg)'].map(v => { n.style.width = ''; n.style.width = v; return n.style.width ? 1 : 0; }).join('');
  }), '11110000');
  assert.equal(await page.evaluate(() => { const n = document.querySelector('div'); n.style.width = 'calc(1px * pow(50% / 1px, 1))'; return n.offsetWidth; }), 100);
};
