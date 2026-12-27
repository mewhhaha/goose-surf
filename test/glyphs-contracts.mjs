// Text in drawings, text in vertical lines, and which font shows a letter.
import assert from 'node:assert/strict';
import { colors } from '../tools/reference-png.mjs';

const RESET = '<!doctype html><style>body{margin:0;font:10px/10px monospace}</style>';
// How much of a rectangle isn't white, in whole percents.
const ink = async (page, x, y, width, height) => {
  const shot = colors(await page.screenshot({ clip: { x, y, width, height } }), width, height);
  let dark = 0;
  for (let i = 0; i < shot.length; i += 3) if (shot[i] < 200) dark++;
  return Math.round(dark * 300 / shot.length);
};
const pixels = async (page, width, height, at) => {
  const shot = colors(await page.screenshot({ clip: { x: 0, y: 0, width, height } }), width, height);
  return at.map(([x, y]) => [...shot.subarray((y * width + x) * 3, (y * width + x) * 3 + 3)].join());
};
const sizes = (page, selector) => page.evaluate(s => [...document.querySelectorAll(s)].map(n => {
  const r = n.getBoundingClientRect();
  return [r.x, r.y, r.width, r.height].map(Math.round).join();
}), selector);

// Text on a path that the element itself has, and text whose lines run down.
export const drawingText = async ({ page }) => {
  await page.setContent(`${RESET}<svg width=200 height=200 font-size=20 font-family=monospace>
    <text><textPath id=own path="M50 20V180">iiii</textPath></text>
    <text id=down x=150 y=20 writing-mode="vertical-rl">iiii</text></svg>`);
  const got = await page.evaluate(() => ['own', 'down'].map(id => {
    const n = document.getElementById(id), a = n.getStartPositionOfChar(0), b = n.getStartPositionOfChar(3);
    return [Math.round(b.x - a.x), b.y - a.y > 30].join();
  }));
  assert.deepEqual(got, ['0,true', '0,true']);
};
// A document that is a drawing gets its load event as a page does.
export const drawingLoads = async ({ page }) => {
  await page.goto('data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" onload="this.setAttribute(\'data-loaded\',\'yes\')"><text y="20">a</text></svg>'));
  assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-loaded')), 'yes');
};
// Digits side by side in one square of a vertical line, made narrower when
// they are too wide, and only breaking where the letters could.
export const combinedDigits = async ({ page }) => {
  await page.setContent(`${RESET}<style>div{writing-mode:vertical-rl;font-size:20px;line-height:20px;position:absolute;top:0}b{font-weight:400;text-combine-upright:all}</style>
    <div style="left:0">X<b id=a>1</b>X</div><div style="left:50px">X<b id=b>1234</b>X</div>
    <div id=c style="left:100px;height:40px">XX<b>12</b></div><div id=d style="left:200px;height:40px">X X<b>12</b></div>`);
  assert.deepEqual(await sizes(page, 'div'), ['0,0,20,44', '50,0,20,44', '100,0,20,40', '200,0,40,40']);
};
// The rows of a textarea run down in vertical writing, and the caret and the
// scroller follow them.
export const verticalTextarea = async ({ page }) => {
  await page.setContent(`${RESET}<style>textarea{position:absolute;top:0;margin:0;border:0;padding:0;width:40px;height:100px;font:20px/20px monospace;resize:none;overflow:auto;scrollbar-width:none}</style>
    <textarea style="left:0;writing-mode:vertical-rl">XX</textarea><textarea style="left:60px;writing-mode:vertical-lr">XX</textarea>
    <textarea style="left:120px;writing-mode:sideways-lr">XX</textarea><textarea id=more style="left:180px;writing-mode:vertical-rl">X
X
X
X</textarea>`);
  const near = [];
  for (const [x, y] of [[20, 0], [0, 0], [60, 0], [80, 0], [120, 76], [120, 30]]) near.push(await ink(page, x, y, 20, 24) > 20);
  assert.deepEqual(near, [true, false, true, false, true, false]);
  assert.deepEqual(await page.evaluate(() => {
    const m = document.getElementById('more');
    m.scrollLeft = -1000;
    return [m.scrollWidth, m.scrollLeft, m.scrollHeight];
  }), [82, -42, 100]);
  await page.mouse.click(70, 95);
  assert.equal(await page.evaluate(() => document.querySelectorAll('textarea')[1].selectionStart), 2);
};
// An inline box that goes on in the next line is open where it was cut, also
// when lines run down.
export const cutBorders = async ({ page }) => {
  await page.setContent(`${RESET}<div style="writing-mode:vertical-rl;position:absolute;left:0;top:0;font-size:20px;line-height:40px"><span style="border:5px solid #00f;color:#fff">X<br>X</span></div>`);
  // The first line is the right one: closed at the top, open at the bottom.
  assert.deepEqual(await pixels(page, 90, 40, [[60, 2], [60, 19], [20, 2], [20, 14]]), ['0,0,255', '255,255,255', '255,255,255', '0,0,255']);
};
// The root element's own lines read as the body does. Its style says otherwise.
export const rootDirection = async ({ page }) => {
  await page.setContent('<!doctype html><style>html::before{content:"x"}body{margin:0}</style><body>');
  const width = await page.evaluate(() => innerWidth);
  assert.equal(await ink(page, width - 20, 0, 20, 20), 0);
  await page.evaluate(() => { document.body.style.direction = 'rtl'; });
  assert.ok(await ink(page, width - 20, 0, 20, 20) > 0);
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).direction), 'ltr');
};
// A size of `math` gets smaller with every step of depth, whatever style is
// shared with an element at another depth.
export const mathDepths = async ({ page }) => {
  await page.setContent('<!doctype html><div style="font-size:100px"><p style="font-size:math">a<p style="font-size:math;math-depth:add(1)">b<p style="font-size:math;math-depth:add(2)">c</div><div style="font-size:100px"><p style="font-size:math">a</div>');
  const got = (await page.evaluate(() => [...document.querySelectorAll('p')].map(n => parseFloat(getComputedStyle(n).fontSize)))).map(Math.round);
  assert.equal(got[0], 100);
  assert.equal(got[3], 100);
  assert.ok(got[1] < 85 && got[1] > 60 && got[2] < got[1] && got[2] > 35, String(got));
};
// What a style says reads back the way Chromium has it.
export const fontValues = async ({ page }) => {
  await page.setContent('<!doctype html><p style="text-orientation:sideways-right;font-variant-emoji:text">x');
  assert.deepEqual(await page.evaluate(() => {
    const s = getComputedStyle(document.querySelector('p'));
    return [s.textOrientation, s.fontVariantEmoji];
  }), ['sideways', 'text']);
};
// Controls whose own lines cross the line they are in stand on their end.
export const turnedControls = async ({ page }) => {
  await page.setContent(`${RESET}<input style="writing-mode:vertical-rl;height:100px"><textarea style="writing-mode:vertical-rl;height:60px"></textarea>`);
  const [a, b] = await page.evaluate(() => [...document.querySelectorAll('input,textarea')].map(n => Math.round(n.getBoundingClientRect().bottom)));
  assert.equal(a, b);
};
