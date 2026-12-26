// Tables, counter styles, style sheets with mistakes, and form controls and
// frames that a page or its attributes size.
import assert from 'node:assert/strict';
import { colors } from '../tools/reference-png.mjs';

// The colour of single pixels in the picture of a page.
const pixels = async (page, width, height, at) => {
  const shot = colors(await page.screenshot({ clip: { x: 0, y: 0, width, height } }), width, height);
  return at.map(([x, y]) => [...shot.subarray((y * width + x) * 3, (y * width + x) * 3 + 3)].join());
};
const sizes = (page, selector) => page.evaluate(s => [...document.querySelectorAll(s)].map(n => { const r = n.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round).join(); }), selector);
const heights = (page, selector) => page.evaluate(s => [...document.querySelectorAll(s)].map(n => n.offsetHeight), selector);
const widths = (page, selector) => page.evaluate(s => [...document.querySelectorAll(s)].map(n => n.offsetWidth), selector);
const RESET = '<!doctype html><style>body{margin:0;font:10px/10px Ahem,monospace}table{border-spacing:0}td,th{padding:0}i{display:inline-block;width:10px;height:10px}</style>';

// What a table's height adds goes to rows and bodies that ask for none.
export const tableHeights = async ({ page }) => {
  await page.setContent(`${RESET}
    <table style="height:100px"><tr style="height:20px"><td><tr><td><div style="height:10px"></div><tr><td><div style="height:30px"></div></table>
    <table style="height:100px"><tr style="height:25%"><td><tr><td>x</table>
    <table style="height:100px"><tbody style="height:40px"><tr><td>x<tbody><tr><td>x</table>
    <table><tr><td rowspan=2 style="height:50px"><td style="height:10px"><tr><td>x</table>
    <table><tr><td><div style="height:20px"></div><tr style="visibility:collapse"><td><div style="height:30px"></div></table>
    <table style="max-height:5px"><tr><td><div style="height:20px"></div></table>`);
  assert.deepEqual(await heights(page, 'tr'), [20, 20, 60, 25, 75, 40, 60, 10, 40, 20, 0, 20]);
  assert.deepEqual(await heights(page, 'table'), [100, 100, 100, 50, 20, 20]);
};
// Columns nothing starts in take no room, a width given in one cell counts
// for its column, and a cell only has to start where there is room.
export const tableColumns = async ({ page }) => {
  await page.setContent(`${RESET}
    <table style="border-spacing:10px"><tr><td colspan=9 style="width:50px"><td style="width:20px"></table>
    <table><tr><td style="width:30px"><tr><td><i></i> <i></i></table>
    <table style="width:100px"><tr><td style="width:50px;max-width:1px"><td><i></i></table>
    <table><tr><td rowspan=2><i></i><td><i></i><td rowspan=2><i></i><tr><td colspan=3 id=over><i></i></table>
    <table style="width:max-content"><tr><td style="width:10%"><i></i><td><i></i></table>`);
  assert.deepEqual(await widths(page, 'table'), [100, 30, 100, 30, 20]);
  assert.deepEqual(await widths(page, 'table:nth-of-type(3) td'), [1, 99]);
};
// Shares of a cell's height, for what scrolls and for what doesn't.
export const cellPercentages = async ({ page }) => {
  await page.setContent(`${RESET}
    <table style="height:100px"><tr><td><div style="height:100%;overflow:auto"><p style="height:500px;margin:0"></p></div></table>
    <table><tr><td style="height:0"><div style="height:100%"></div><td><div style="height:80px"></div></table>
    <table><tr style="height:60px"><td><div style="height:100%"></div></table>
    <table><tr><td style="height:50px"><canvas width=10 height=10 style="height:200%;display:block"></canvas><td><div style="height:120px"></div></table>
    <table style="width:120px;border-spacing:10px"><tr><td style="padding-left:30%"><div>x</div></table>`);
  assert.deepEqual(await heights(page, 'td:first-child>:first-child'), [100, 80, 0, 100, 10]);
  assert.equal(await page.evaluate(() => getComputedStyle([...document.querySelectorAll('td')].at(-1)).paddingLeft), '30px');
};
// A row's background goes on behind cells of several rows, and borders that
// cells share stay in front of a positioned cell.
export const tableBackgrounds = async ({ page }) => {
  await page.setContent(`${RESET}<style>td{width:20px;height:20px}.a{border-spacing:10px}.b{border-collapse:collapse;position:absolute;left:100px;top:0}.b td{border:4px solid blue;background:lime}</style>
    <table class=a><tr style="background:red"><td><td rowspan=2><tr><td></table>
    <table class=b><tr><td><td style="position:relative"></table>`);
  const seen = await pixels(page, 180, 80, [[20, 20], [50, 20], [50, 50], [20, 50], [35, 20], [113, 12], [125, 12], [137, 12]]);
  assert.deepEqual(seen, ['255,0,0', '255,0,0', '255,0,0', '255,255,255', '255,255,255', '0,255,0', '0,0,255', '0,255,0']);
};
// Headers are centered unless the table is aligned otherwise, and both parts
// of border-spacing move together.
export const tableStyles = async ({ page }) => {
  await page.setContent(`${RESET}<style>th{width:50px}</style><table><tr><th><i></i></table><table style="text-align:end"><tr><th><i></i></table>
    <table id=t style="border-spacing:10px 20px;transition:border-spacing 100s linear -50s"><tr><td>x</table>`);
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('i')].map(n => n.offsetLeft)), [20, 40]);
  assert.deepEqual(await page.evaluate(() => {
    const seen = [getComputedStyle(t).borderSpacing];
    t.style.borderSpacing = '20px';
    seen.push(getComputedStyle(t).borderSpacing);
    t.style.transition = 'none';
    t.style.borderSpacing = 'initial';
    return [...seen, getComputedStyle(t).borderSpacing];
  }), ['10px 20px', '15px 20px', '0px']);
};
// A page's own counter styles: their systems, ranges, padding and fallbacks.
export const counterStyles = async ({ page }) => {
  await page.setContent(`<!doctype html><style>
    @counter-style dice { system: fixed 2; symbols: "aa" "b"; suffix: " "; fallback: lower-roman }
    @counter-style padded { system: extends decimal; pad: 3 "0"; negative: "(" ")" }
    @counter-style sum { system: additive; additive-symbols: 5 "V", 1 "I"; range: 1 8 }
    @counter-style bad { system: cyclic }
    b{font:10px/10px Ahem,monospace;display:block;width:max-content}b::before{content:var(--c)}</style>
    <b style="counter-set:n 2;--c:counter(n,dice)"></b><b style="counter-set:n 8;--c:counter(n,dice)"></b>
    <b style="counter-set:n 7;--c:counter(n,padded)"></b><b style="counter-set:n -7;--c:counter(n,padded)"></b>
    <b style="counter-set:n 8;--c:counter(n,sum)"></b><b style="counter-set:n 12;--c:counter(n,sum)"></b><b style="counter-set:n 100;--c:counter(n,bad)"></b><b id=one>x</b>`);
  const [one, ...rest] = (await page.evaluate(() => [...document.querySelectorAll('b')].map(n => n.getBoundingClientRect().width))).reverse();
  assert.deepEqual(rest.reverse().map(w => Math.round(w / one)), [2, 4, 3, 3, 4, 2, 3]);
  assert.equal(await page.evaluate(() => {
    const rule = document.styleSheets[0].cssRules[0];
    rule.symbols = '"cccc"';
    return rule.symbols + rule.system;
  }), '"cccc"fixed 2');
  assert.equal(Math.round((await page.evaluate(() => document.querySelector('b').getBoundingClientRect().width)) / one), 4);
};
// Mistakes in a style sheet cost only the rule or declaration they are in.
export const brokenSheets = async ({ page }) => {
  await page.setContent(`<!doctype html><style>
    @import url("data:text/css,%23imported%7Bwidth%3A11px%7D");
    #a{width:12px;width:;color:red;;width:12zz}
    #b,!{width:99px} #b{width:13px}
    @nonsense x {#c{width:99px}} #c{width:14px}
    #d{width:15px;foo(;width:99px;);height:5px}
    #e{width:16px} } #e{width:99px} #e{height:6px}
    @import url("data:text/css,%23a%7Bwidth%3A99px%7D");
    #f{width:17px</style><p id=imported></p><p id=a></p><p id=b></p><p id=c></p><p id=d></p><p id=e></p><p id=f></p>`);
  await page.waitForFunction(() => document.querySelector('#imported').offsetWidth === 11);
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('p')].map(n => [n.offsetWidth, n.offsetHeight].join())), ['11,0', '12,0', '13,0', '14,0', '15,5', '16,6', '17,0']);
};
// Checkboxes a page draws itself, and controls as large as what is in them.
export const ownControls = async ({ page }) => {
  await page.setContent(`<!doctype html><style>body{margin:0}input{display:block;margin:0}.c{appearance:none;width:20px;height:20px;background:blue}.c::before{content:"";display:block;width:10px;height:10px;background:red}
    .f{field-sizing:content;font:10px/10px Ahem,monospace;border:0;padding:0}</style><input type=checkbox class=c><input class=f value=x><input class=f value=xxxxx><textarea class=f style="display:block">x\nxxx</textarea>`);
  assert.deepEqual(await pixels(page, 30, 30, [[5, 5], [15, 15], [25, 5]]), ['255,0,0', '0,0,255', '255,255,255']);
  const [, one, five] = await widths(page, 'input');
  assert.ok(five > one * 4, `${one} ${five}`);
  assert.deepEqual(await heights(page, 'textarea'), [20]);
  assert.equal(await page.evaluate(() => { const n = document.querySelector('.f'); const was = n.offsetWidth; n.value = 'xxxxxxxx'; return n.offsetWidth > was * 6; }), true);
};
// The margins a frame's attributes ask for, and what attributes align.
export const alignedContent = async ({ page }) => {
  await page.setContent(`<!doctype html><style>body{margin:0;width:100px}</style><iframe marginwidth=7 marginheight=9 srcdoc="<div>x</div>" style="display:block;border:0;width:50px;height:30px"></iframe>
    <div align=center><p style="width:40px;margin:0">x</p></div><div align=right><p style="width:40px;margin:0">x</p></div><center><p style="width:20px;margin:0">x</p></center>`);
  await page.waitForFunction(() => document.querySelector('iframe').contentDocument?.querySelector('div'));
  assert.deepEqual(await page.evaluate(() => { const r = document.querySelector('iframe').contentDocument.querySelector('div').getBoundingClientRect(); return [r.x, r.y, r.width]; }), [7, 9, 36]);
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('p')].map(n => n.getBoundingClientRect().x)), [30, 60, 40]);
};
// A mark that is higher than the first line moves it down.
export const listMarks = async ({ page }) => {
  await page.setContent(`<!doctype html><style>body{margin:0;font:16px/18px serif}ol{margin:0}li::marker{line-height:40px}.i::marker{line-height:18px}</style>
    <ol><li><p style="margin:0">x</p><li><li><p style="height:30px;margin:0"></p><li class=i>x</ol>`);
  assert.deepEqual(await heights(page, 'li'), [29, 29, 40, 18]);
  assert.equal(await page.evaluate(() => document.querySelector('p').offsetTop), 11);
};
