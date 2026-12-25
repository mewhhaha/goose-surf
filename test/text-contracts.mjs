// How text is laid out and drawn. The expected values are Chromium's.
import assert from 'node:assert/strict';
import { colors } from '../tools/reference-png.mjs';

const head = '<!doctype html><meta charset=utf-8><style>body{margin:8px;font:20px/24px "Liberation Serif",serif}</style>';
// What stands on each line of the elements a selector finds.
const lines = (page, sel) => page.evaluate(sel => [...document.querySelectorAll(sel)].map(e => {
  const out = []; let top = null;
  const walk = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
  for (let n; (n = walk.nextNode());) for (let i = 0; i < n.length; i++) {
    const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + 1);
    const b = r.getClientRects()[0];
    if (!b || !b.width || /[\u0300-\u036f\u2060]/.test(n.data[i])) continue;
    if (top === null || Math.abs(b.top - top) > 8) out.push('');
    top = b.top;
    out[out.length - 1] += n.data[i];
  }
  return out.map(s => s.trim()).join('|');
}), sel);
const widths = (page, sel) => page.evaluate(sel => [...document.querySelectorAll(sel)].map(e => e.getBoundingClientRect().width), sel);
const near = (a, b, by = 0.1) => assert.ok(Math.abs(a - b) <= by, `${a} is not ${b}`);

export const textCases = async ({ page }) => {
  await page.setContent(head + `<style>p{text-transform:uppercase}</style><p>straße ﬁn ŉ<p lang=tr>iı<p lang=el>Άλφα ΐ<p lang=lt>i̇́
    <p style="text-transform:capitalize">it’s o'neill ǆ “quoted” x-ray<p lang=nl style="text-transform:capitalize">ijsland<p lang=tr style="text-transform:lowercase">Iİ<p style="text-transform:lowercase">ΟΔΟΣ ΣΑ`);
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('p')].map(p => p.innerText.trim())),
    ['STRASSE FIN ʼN', 'İI', 'ΑΛΦΑ Ϊ', 'I\u0301', 'It’s O\'neill ǅ “Quoted” X-Ray', 'IJsland', 'ıi', 'οδος σα']);
  // Letters go on over the edges of elements, numbers don't. Hangul doesn't join to Latin letters.
  await page.setContent(head + '<p style="text-transform:capitalize"><b>1</b>í <b>漢</b>é <b>a</b>í 1í 한é');
  assert.equal(await page.evaluate(() => document.querySelector('p').innerText.trim()), '1Í 漢é Aí 1í 한É');
};
export const lineBreaks = async ({ page }) => {
  const texts = ['a?b', '1234-5678', 'x-ray', 'a/b', 'a—b', 'f(x)', '$(5)', 'a\u200bb', '日本語。', '「日本」', '100%の', 'ab\u00a0cd', 'a\u2060-b', '한국어 말', '日本𠀀𠀁', 'a…b', '－5', 'x\u0301-y', 'T\u200bA'];
  await page.setContent(head + '<style>div{width:0}</style>' + texts.map(t => `<div>${t}</div>`).join(''));
  assert.deepEqual(await lines(page, 'div'), ['a?|b', '1234-|5678', 'x-|ray', 'a/b', 'a|—|b', 'f(x)', '$(5)', 'a|b', '日|本|語。', '「日|本」', '100%|の', 'ab\u00a0cd', 'a-|b', '한|국|어|말', '日|本|𠀀|𠀁', 'a…|b', '－|5', 'x-|y', 'T|A']);
  await page.setContent(head + `<style>div{width:0}</style><div style="word-break:break-all">ab.c</div><div style="word-break:keep-all">日本 語</div>
    <div lang=ja style="line-break:strict">ァア</div><div lang=ja style="line-break:loose">あ々</div><div><b>日</b>。<b>本</b></div><div style="hyphens:none">so&shy;ft</div>
    <div style="word-break:break-word"><b>x</b><b>y</b></div>`);
  assert.deepEqual(await lines(page, 'div'), ['a|b.|c', '日本|語', 'ァ|ア', 'あ|々', '日。|本', 'soft', 'x|y']);
  // An alef that its lam has taken in is still a letter. Ellipses can't start a line after one.
  await page.setContent(head + `<style>div{width:0}</style><div><b>لا</b>$5</div><div><b>لا</b>Σ</div><div><b>مر</b><b>لا</b>“</div><div style="line-break:loose">a1…»</div>`);
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('div')].map(d => d.clientHeight / 24)), [1, 1, 1, 1]);
  // Time that grows with the square of these lengths would be half a minute.
  const start = Date.now();
  await page.setContent(head + `<style>div{width:200px}</style><div>${'🇸🇪'.repeat(20000)}</div><div style="text-transform:uppercase">ß a${'\u0301'.repeat(40000)}</div><div style="text-transform:capitalize">ß a${'\u0301'.repeat(40000)}</div>`);
  assert.ok(await page.evaluate(() => document.body.offsetHeight) > 1000);
  assert.ok(Date.now() - start < 10000);
  // Beside boxes in the line, at the edges of elements that don't wrap.
  await page.setContent(head + `<style>div{width:0}i{display:inline-block;width:20px;height:9px}span{white-space:nowrap}</style>
    <div>a<i></i>b</div><div><span>a<i></i></span>b</div><div><span>a</span><i></i>b</div>`);
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('div')].map(d => d.clientHeight / 24)), [3, 2, 3]);
};
export const textSpaces = async ({ page }) => {
  await page.setContent(head + `<style>b,u{font-weight:400;text-decoration:none;white-space:nowrap}</style><b>国A国</b> <b style="text-autospace:normal">国A国</b>
    <u>&#x200d;ze</u><u style="letter-spacing:4px">&#x200d;ze</u> <u style="letter-spacing:4px">a\u200bb</u> <br><u>T\u200bA</u><br><u>TA</u>`);
  const [none, normal] = await widths(page, 'b');
  near(normal - none, 5);
  const [plain, spaced, apart, across, pair] = await widths(page, 'u');
  near(spaced - plain, 8); near(apart, 8 + 20 * (909 + 1024) / 2048, 0.6); near(across, pair);
  // Newlines between ideographs, and beside a zero-width space, aren't spaces.
  await page.setContent(head + '<p lang=ja><b>あ\nい</b> <b>あい</b> <b>a\u200b\nb</b> <b>ab</b>');
  const w = await widths(page, 'b');
  near(w[2], w[3]);
};
export const textJustified = async ({ page }) => {
  await page.setContent(head + `<style>div{width:200px;text-align-last:justify}</style><div>aa <b>bb</b></div><div>日本<b>語</b></div>
    <div style="text-justify:inter-character">ab<b>c</b></div><div style="text-justify:none">aa <b>bb</b></div>`);
  const at = await page.evaluate(() => [...document.querySelectorAll('b')].map(b => Math.round(b.getBoundingClientRect().right)));
  assert.deepEqual(at.slice(0, 3), [208, 208, 208]);
  assert.ok(at[3] < 60, String(at));
  assert.equal(await page.evaluate(() => { const s = document.body.style; s.textJustify = 'distribute'; return s.textJustify + ' ' + getComputedStyle(document.body).textJustify; }), 'inter-character inter-character');
};
export const spacingMotion = async ({ page }) => {
  await page.setContent(head + '<p>x');
  assert.deepEqual(await page.evaluate(() => {
    const p = document.querySelector('p'), out = [];
    for (const [k, a, b] of [['letterSpacing', 'normal', '10px'], ['wordSpacing', 'normal', '10px'], ['tabSize', '4', '0']]) {
      const m = p.animate([{ [k]: a }, { [k]: b }], { duration: 1000, easing: 'cubic-bezier(0,0,1,2)' }); m.pause();
      m.effect.updateTiming({ easing: 'linear' });
      for (const t of [0, 500]) { m.currentTime = t; out.push(getComputedStyle(p)[k]); }
      m.cancel();
    }
    return out;
  }), ['normal', '5px', '0px', '5px', '4', '2']);
};
// Marks go on their letters, wherever the font has them.
export const letterMarks = async ({ page }) => {
  await page.setContent(head);
  const [x, marked, shin, pointed] = await page.evaluate(() => {
    const c = document.createElement('canvas').getContext('2d'); c.font = '100px "Liberation Serif"';
    return ['x', 'x\u0301', 'ש', 'ש\u05b8'].map(t => { const m = c.measureText(t); return [m.width, m.actualBoundingBoxRight, m.actualBoundingBoxAscent, m.actualBoundingBoxDescent]; });
  });
  near(marked[0], x[0]); near(marked[1], x[1], 1.5); assert.ok(marked[2] > x[2] + 10, `${marked}`);
  near(pointed[0], shin[0]); assert.ok(pointed[3] > shin[3] + 8, `${pointed}`);
};
export const textStrokes = async ({ page }) => {
  await page.setViewportSize({ width: 300, height: 200 });
  const seen = async style => {
    await page.setContent(`<!doctype html><style>body{margin:0;background:white}div{font:bold 100px/110px "Liberation Sans";${style}}</style><div>HI</div>`);
    const shot = colors(await page.screenshot(), 300, 200), all = {};
    for (let i = 0; i < shot.length; i += 3) { const k = shot.subarray(i, i + 3).join(); all[k] = (all[k] ?? 0) + 1; }
    return rgb => all[rgb] ?? 0;
  };
  let n = await seen('color:blue;-webkit-text-stroke:6px red');
  assert.ok(n('255,0,0') > 1000 && n('0,0,255') > 500, `${n('255,0,0')} ${n('0,0,255')}`);
  n = await seen('color:blue;-webkit-text-stroke:2px red;-webkit-text-fill-color:transparent');
  assert.ok(n('255,0,0') > 300 && n('0,0,255') === 0);
  n = await seen('color:blue;-webkit-text-fill-color:lime;text-decoration:underline');
  assert.ok(n('0,255,0') > 1000 && n('0,0,255') === 0);
  const over = await seen('color:blue;-webkit-text-stroke:10px red'), under = await seen('color:blue;-webkit-text-stroke:10px red;paint-order:stroke');
  assert.ok(under('0,0,255') > over('0,0,255') + 800);
};
export const nestedLists = async ({ page }) => {
  await page.setContent(`<style>.a,.b{ .c &, > i, em & { color: red } }</style><div class=c><p class=a>1<i>2</i></p></div><p class=b>3<i>4</i></p><em><p class=b>5</p></em><p class=c>6</p>`);
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('p,i')].map(e => getComputedStyle(e).color === 'rgb(255, 0, 0)')),
    [true, true, false, true, true, false]);
};
