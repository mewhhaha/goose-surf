// Large initial letters, which line a box is aligned by, and lines without text.
import assert from 'node:assert/strict';
import { colors } from '../tools/reference-png.mjs';

// The letter fills its lines, and those beside it keep clear of it.
export const initialLetters = async ({ page }) => {
  await page.setViewportSize({ width: 300, height: 200 });
  const layout = async (letter, style = '', html = 'Hbc def ghi jkl mno pqr stu vwx yz', block = '') => {
    await page.setContent(`<!doctype html><style>body{margin:0;background:white}p{margin:0;width:160px;font:20px/25px "Liberation Sans";${style}}p::first-letter{color:red;initial-letter:${letter};${block}}</style><p>${html}</p><hr>`);
    const shot = colors(await page.screenshot(), 300, 200);
    let l = 300, t = 200, r = 0, b = 0;
    for (let y = 0; y < 200; y++) for (let x = 0; x < 300; x++) {
      const i = (y * 300 + x) * 3;
      if (shot[i] > 200 && shot[i + 1] < 100 && shot[i + 2] < 100) { l = Math.min(l, x); r = Math.max(r, x + 1); t = Math.min(t, y); b = Math.max(b, y + 1); }
    }
    return page.evaluate(ink => {
      const p = document.querySelector('p'), lines = [];
      const walk = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
      let first = true;
      for (let n; n = walk.nextNode();) for (let i = 0; i < n.length; i++) {
        if (!n.data[i].trim()) continue;
        if (first) { first = false; continue; }
        const e = document.createRange(); e.setStart(n, i); e.setEnd(n, i + 1);
        const q = e.getBoundingClientRect();
        if (lines.at(-1)?.[1] !== Math.round(q.top)) lines.push([Math.round(q.left), Math.round(q.top)]);
      }
      return { ink, lines, height: p.offsetHeight };
    }, [l, t, r, b]);
  };
  // Where the letter is (left, top, right, bottom), where each line beside or
  // under it starts, and how high the paragraph is.
  const same = async (args, ink, lines, height) => assert.deepEqual(await layout(...args), { ink, lines, height }, args.join('; '));
  await same(['normal'], [2, 5, 13, 19], [[14, 1], [0, 26], [0, 51]], 75);
  await same(['3'], [1, 5, 52, 69], [[53, 1], [53, 26], [53, 51]], 75);
  await same(['3 1'], [1, 5, 52, 69], [[53, 51], [0, 76], [0, 101]], 125);
  await same(['2 3'], [1, 5, 32, 44], [[33, 1], [33, 26], [33, 51]], 75);
  await same(['3', 'direction:rtl'], [108, 5, 159, 69], [[20, 1], [9, 26], [15, 51]], 75);
  await same(['3', '', 'H<br>b<br>c d'], [1, 5, 52, 69], [[53, 26], [53, 51]], 75);
  await same(['2.5', 'text-indent:10px'], [20, 6, 62, 57], [[62, 14], [62, 39], [0, 64]], 88);
  await same(['3', '', 'Hbc def ghi jkl mno pqr stu vwx yz', 'padding:5px;margin-right:10px'], [6, 5, 57, 69], [[73, 1], [73, 26], [73, 51], [0, 76]], 100);
  const turned = await layout('3', 'writing-mode:vertical-rl;height:160px;width:auto');
  assert.deepEqual(turned.ink, [6, 1, 70, 52]);
  assert.deepEqual(turned.lines[0], [52, 53]);
};
// Which line of a box is on the line around it, and that vertical-align sets
// the choice back.
export const lineSources = async ({ page }) => {
  await page.setContent(`<!doctype html><style>body{margin:0;font:20px/20px "Liberation Sans"}.r{height:100px}.b{display:inline-block;width:20px}i{display:inline-block;width:5px;height:5px}</style>` +
    ['', 'baseline-source:first', 'baseline-source:last', 'overflow:hidden', 'overflow:hidden;baseline-source:first', 'overflow:hidden;baseline-source:last',
      'display:inline-flex;flex-direction:column', 'display:inline-flex;flex-direction:column;baseline-source:last',
      'baseline-source:first;vertical-align:baseline'].map(x => `<div class=r><i></i><div class=b style="${x}"><div>a</div><div>b</div><div>c</div></div></div>`).join('') +
    '<div class=r><i></i><textarea style="font:20px/20px Liberation Sans;border:0;padding:0;margin:0;height:60px;baseline-source:first">a</textarea></div>');
  // How far the bottom of the small box is under the top of the other.
  const at = await page.evaluate(() => [...document.querySelectorAll('.r')].map(r => Math.round(r.children[0].getBoundingClientRect().bottom - r.children[1].getBoundingClientRect().top)));
  assert.deepEqual(at, [57, 17, 57, 60, 17, 57, 17, 57, 57, 17]);
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('.b')].map(b => getComputedStyle(b).baselineSource)),
    ['auto', 'first', 'last', 'auto', 'first', 'last', 'auto', 'last', 'auto']);
};
// Edges along the line make a line, those over and under it don't. In quirks
// mode a line has the height of what is in it.
export const linesWithoutText = async ({ page }) => {
  const edges = ['', 'padding-top:1px', 'border-bottom:1px solid', 'margin-top:3px', 'padding-left:1px', 'margin-right:-1px', 'margin-left:1px;padding-left:0;padding-right:0;margin-right:-1px', 'padding-left:1px;margin-left:-1px'];
  await page.setContent(`<!doctype html><style>.w{display:flow-root}.w>div{line-height:0}.w>div::after{content:"";display:flow-root;margin-top:50px}</style>` + edges.map(e => `<div class=w><div><span style="${e}"></span></div></div>`).join(''));
  // Without a line the margin goes through the box, which is then empty.
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('.w>div')].map(d => d.offsetHeight)), [0, 0, 0, 0, 50, 50, 50, 50]);
  const lines = ['<br>', '<br style="line-height:5px">', '<br style="line-height:0">', '<br style="line-height:50px">', 'x<br style="line-height:50px">', '<span style="line-height:5px">x</span>',
    'x<span style="line-height:0">x</span>', '<b style="line-height:3px"><span style="line-height:9px">x</span></b>', '<br style="font-size:40px">', '<br style="line-height:5px"><br>'];
  const heights = async type => {
    await page.setContent(`${type}<body style="font:20px/20px 'Liberation Sans'">` + lines.map(x => `<div>${x}</div>`).join(''));
    return page.evaluate(() => [...document.querySelectorAll('body>div')].map(d => d.offsetHeight));
  };
  assert.deepEqual(await heights(''), [20, 5, 0, 50, 20, 5, 20, 9, 20, 25]);
  assert.deepEqual(await heights('<!doctype html>'), [20, 20, 20, 20, 20, 20, 20, 20, 20, 40]);
};
