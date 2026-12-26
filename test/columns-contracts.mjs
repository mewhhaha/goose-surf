// Page checks for columns: where boxes break, and what goes on beside them.
import assert from 'node:assert/strict';
const base = '<!doctype html><style>body{margin:0}.c{column-count:4;column-fill:auto;column-gap:0;width:400px;height:100px;position:relative}';
// Every piece of the boxes that match, as x,y,width,height.
const pieces = (page, selector) => page.evaluate(s => [...document.querySelectorAll(s)].map(n =>
  [...n.getClientRects()].map(r => [r.x, r.y, r.width, r.height].map(Math.round).join()).join(' ')), selector);
// A box with a height of its own ends where that height is used up. What sticks out of it goes on beside the content that follows.
export const columnHeights = async ({ page }) => {
  await page.setContent(`${base}</style><div class=c><div id=a style="height:150px"><div class=k style="height:60px;break-inside:avoid"></div><div class=k style="height:60px;break-inside:avoid"></div></div><p style="margin:0;height:30px"></p></div>`);
  assert.deepEqual(await pieces(page, '#a,.k,p'), ['0,0,100,100 100,0,100,50', '0,0,100,60', '100,0,100,60', '100,50,100,30']);
  await page.setContent(`${base}</style><div class=c><div id=a style="height:50px"><div id=b style="height:170px"></div></div><p style="margin:0;height:80px"></p></div>`);
  assert.deepEqual(await pieces(page, '#a,#b,p'), ['0,0,100,50 100,0,100,0', '0,0,100,100 100,0,100,70', '0,50,100,50 100,0,100,30']);
};
// The margin after a break the page asks for stays, the one after any other break doesn't.
export const columnMargins = async ({ page }) => {
  await page.setContent(`${base}p{margin:20px 0;height:70px;break-inside:avoid}</style><div class=c><p></p><p style="break-before:column"></p><p></p></div>`);
  assert.deepEqual(await pieces(page, 'p'), ['0,20,100,70', '100,20,100,70', '200,0,100,70']);
};
// Boxes across all columns: inside of a line of text, and with margins that join.
export const columnSpanners = async ({ page }) => {
  await page.setContent(`<!doctype html><style>body{margin:0}article{columns:2;column-gap:0;width:200px;font:10px/10px Ahem,monospace;orphans:1;widows:1}.s{column-span:all;height:20px;margin:10px 0}.f{float:left;width:50px;height:10px}</style>
    <article><i>x<br>x<b class=s style="display:block"></b>x<br>x</i></article>
    <article><p class=s></p><p class=s style="margin:30px 0"></p><p class=s></p></article>
    <article><div class=f></div><p class=s></p><div class=f></div></article>`);
  assert.deepEqual(await pieces(page, 'article,.s,.f'), ['0,0,200,60', '0,20,200,20', '0,60,200,140', '0,70,200,20', '0,120,200,20', '0,170,200,20', '0,200,200,50', '0,200,50,5 100,200,50,5', '0,215,200,20', '0,245,50,5 100,245,50,5']);
};
// Columns inside of columns, and grids whose rows grow at a break.
export const columnNesting = async ({ page }) => {
  await page.setContent(`${base}.i{columns:2;column-gap:0;column-fill:auto}</style><div class=c><p style="margin:0;height:50px"></p><div class=i><div id=a style="height:200px"></div></div></div>`);
  assert.deepEqual(await pieces(page, '.i,#a'), ['0,50,100,50 100,0,100,100', '0,50,50,50 50,50,50,50 100,0,50,100']);
  await page.setContent(`${base}.g{display:grid;grid-template-columns:50px 50px}.k{height:60px;break-inside:avoid}</style><div class=c><div class=g><div class=x><div class=k></div><div class=k></div></div><div class=x></div><div class=y style="height:20px"></div></div></div>`);
  assert.deepEqual(await pieces(page, '.g,.x,.k,.y'), ['0,0,100,100 100,0,100,80', '0,0,50,100 100,0,50,60', '0,0,50,60', '100,0,50,60', '50,0,50,100 150,0,50,60', '100,60,50,20']);
};
// An inner set is laid out again for the outer columns. Floats in it keep their size.
export const columnFloats = async ({ page }) => {
  await page.setContent(`${base}.i{columns:2;column-gap:0;column-fill:auto}.f{float:left;width:20px;height:20px}.r{display:flow-root;width:20px}</style>
    <div class=c><div class=i><div class=f></div><div style="column-span:all;height:12px"></div></div></div>
    <div class=c><div class=i><div class=r style="height:60px"></div><div class=r style="height:50px"></div></div></div>`);
  assert.deepEqual(await pieces(page, '.f,.r'), ['0,0,20,10 50,0,20,10', '0,100,20,60', '0,160,20,40 50,100,20,10']);
};
// Positioned boxes in columns of vertical text.
export const columnPlaces = async ({ page }) => {
  await page.setContent(`<!doctype html><style>body{margin:0}.v{writing-mode:vertical-rl;column-count:2;column-fill:auto;column-gap:0;width:100px;height:200px;position:relative}</style>
    <div class=v><div style="width:120px"></div><div id=r style="position:relative;width:60px"><div id=a style="position:absolute;right:20px;top:10px;width:30px;height:30px"></div></div></div>`);
  assert.deepEqual(await pieces(page, '#r,#a'), ['20,100,60,100', '30,110,30,30']);
};
