// Regression tests for #493 (F3: text-decoration thickness, nested ruby and
// text-emphasis over ruby placement, emphasis punctuation exceptions and mark
// shapes). Runs offline on both Node (KS_HOST=) and Native (KS_HOST=out/ks-serve).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { colors } from '../tools/reference-png.mjs';

const { chromium } = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const serifB64 = readFileSync(resolve('fonts/LiberationSerif-Regular.ttf')).toString('base64');
const monoB64 = readFileSync(resolve('fonts/LiberationMono-Regular.ttf')).toString('base64');

const fontsCss = `
  @font-face { font-family: TestSerif; src: url(data:font/ttf;base64,${serifB64}) format('truetype'); }
  @font-face { font-family: TestMono; src: url(data:font/ttf;base64,${monoB64}) format('truetype'); }
  body { margin: 8px; background: white; }
`;

const W = 320, H = 220;

function channelBounds(rgb, w, h, pick) {
  let minX = w, maxX = -1, minY = h, maxY = -1, count = 0;
  for (let i = 0; i < rgb.length; i += 3) {
    if (!pick(rgb[i], rgb[i + 1], rgb[i + 2])) continue;
    const p = i / 3, x = p % w, y = Math.floor(p / w);
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    count++;
  }
  return { minX, maxX, minY, maxY, count };
}

const isRed = (r, g, b) => r > g + 16 && r > b + 16;
const isGreen = (r, g, b) => g > r + 16 && g > b + 16;
const isBlue = (r, g, b) => b > r + 16 && b > g + 16;

const native = process.env.KS_HOST;
const host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'],
  { stdio: ['ignore', 'pipe', 'inherit'] });
const exited = once(host, 'exit');

try {
  const [line] = await once(host.stdout, 'data');
  const browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  const page = await browser.newPage();
  await page.setViewportSize({ width: W, height: H });

  await page.setContent(`<!doctype html><meta charset="utf-8"><style>${fontsCss}</style><style id="case"></style><main id="root"></main>`);
  await page.evaluate(async () => {
    await Promise.all([
      document.fonts.load('16px TestSerif', 'ABCDEF●'),
      document.fonts.load('32px TestMono', 'TextM•◦●○◉◎▲△﹅﹆^'),
    ]);
    await document.fonts.ready;
  });

  async function render(bodyHtml, extraCss = '') {
    await page.evaluate(([html, css]) => {
      document.getElementById('case').textContent = css;
      document.getElementById('root').innerHTML = html;
    }, [bodyHtml, extraCss]);
    const png = await page.screenshot();
    return colors(png, W, H);
  }

  // 1. Nested ruby stacking with large line-height (line-height: 5) and tight
  //    line-height (line-height: 1) across horizontal-tb, vertical-rl, vertical-lr.
  //    Verifies outer <rt> never collides with inner <rt> on `over` and never
  //    expands by half-leading on `under`, and matches text-emphasis over ruby
  //    byte-for-byte on all six modes (IDs 15-20).
  const rubyModes = [
    ['horz-over', 'horizontal-tb', 'over', 'over right', false, false],
    ['horz-under', 'horizontal-tb', 'under', 'under right', false, true],
    ['vrl-over', 'vertical-rl', 'over', 'over right', true, false],
    ['vlr-over', 'vertical-lr', 'over', 'over right', true, false],
    ['vrl-under', 'vertical-rl', 'under', 'over left', true, true],
    ['vlr-under', 'vertical-lr', 'under', 'over left', true, true],
  ];

  for (const [label, wm, rp, tep, vertical, under] of rubyModes) {
    // 1a. Exact pixel parity between text-emphasis over ruby and nested ruby
    //     under line-height: 5 (using bundled TestSerif).
    const baseStyle = `div { font: 16px/5 TestSerif; writing-mode: ${wm}; ruby-position: ${rp}; }`;
    const emphRgb = await render(
      `<div style="text-emphasis-position: ${tep}">A<span style="text-emphasis: circle">B<ruby>C<rt>aa</rt>D<rt>bb</rt></ruby>E</span>F</div>`,
      baseStyle,
    );
    const nestedRgb = await render(
      `<div>A<ruby>B<rt>&#x25CF;</rt></ruby><ruby><ruby>C<rt>aa</rt></ruby><rt>&#x25CF;</rt></ruby><ruby><ruby>D<rt>bb</rt></ruby><rt>&#x25CF;</rt></ruby><ruby>E<rt>&#x25CF;</rt></ruby>F</div>`,
      baseStyle,
    );
    let diff = 0;
    for (let i = 0; i < emphRgb.length; i += 3) {
      if (Math.max(Math.abs(emphRgb[i] - nestedRgb[i]), Math.abs(emphRgb[i + 1] - nestedRgb[i + 1]), Math.abs(emphRgb[i + 2] - nestedRgb[i + 2])) > 1) diff++;
    }
    assert.equal(diff, 0, `${label}: text-emphasis over ruby must match nested ruby (diff=${diff}px)`);

    // 1b. Independent RGB ink geometry on nested ruby: blue base, green inner
    //     <rt>, red outer <rt> must be strictly ordered and compact (container
    //     stays 80px on line-height: 5).
    const inkCss = `
      div { font: 16px/5 TestSerif; writing-mode: ${wm}; ruby-position: ${rp}; color: blue; }
      .in { color: green; }
      .out { color: red; }
    `;
    const stackedRgb = await render(
      `<div id="d"><ruby><ruby>C<rt class="in">aa</rt></ruby><rt class="out">&#x25CF;</rt></ruby></div>`,
      inkCss,
    );
    const geom = await page.evaluate(() => {
      const box = el => { const r = el.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; };
      return {
        div: box(document.getElementById('d')),
        innerRt: box(document.querySelector('.in')),
        outerRt: box(document.querySelector('.out')),
      };
    });
    const baseInk = channelBounds(stackedRgb, W, H, isBlue);
    const inInk = channelBounds(stackedRgb, W, H, isGreen);
    const outInk = channelBounds(stackedRgb, W, H, isRed);
    assert(baseInk.count > 0 && inInk.count > 0 && outInk.count > 0, `${label}: all three ink layers must paint`);
    if (vertical) {
      assert.equal(geom.div[2], 80, `${label}: vertical line-height:5 container must stay 80px wide`);
      if (under) {
        // left of base: outer < inner < base
        assert(outInk.maxX < inInk.minX && inInk.maxX < baseInk.minX, `${label}: red outer left of green inner left of blue base`);
        assert(inInk.minX - outInk.maxX <= 12, `${label}: outer mark must stay adjacent to inner rt, not displaced by half-leading`);
      } else {
        // right of base: base < inner < outer
        assert(baseInk.maxX < inInk.minX && inInk.maxX < outInk.minX, `${label}: red outer right of green inner right of blue base`);
        assert(outInk.minX - inInk.maxX <= 12, `${label}: outer mark must stay adjacent to inner rt`);
      }
    } else {
      assert.equal(geom.div[3], 80, `${label}: horizontal line-height:5 container must stay 80px tall`);
      if (under) {
        // below base: base < inner < outer
        assert(baseInk.maxY < inInk.minY && inInk.maxY < outInk.minY, `${label}: red outer below green inner below blue base`);
        assert(outInk.minY - inInk.maxY <= 12, `${label}: outer mark must stay adjacent to inner rt, not displaced by half-leading`);
      } else {
        // above base: outer < inner < base
        assert(outInk.maxY < inInk.minY && inInk.maxY < baseInk.minY, `${label}: red outer above green inner above blue base`);
        assert(inInk.minY - outInk.maxY <= 12, `${label}: outer mark must stay adjacent to inner rt`);
      }
    }

    // 1c. Padded <rt> with text-emphasis: emphasis mark clears the padded <rt> box.
    const padCss = `
      div { font: 16px/5 TestSerif; writing-mode: ${wm}; ruby-position: ${rp}; color: blue;
            text-emphasis: circle red; text-emphasis-position: ${tep}; }
      rt { color: green; padding: ${vertical ? '0 4px' : '4px 0'}; }
    `;
    const padRgb = await render(`<div><ruby>C<rt>aa</rt></ruby></div>`, padCss);
    const pIn = channelBounds(padRgb, W, H, isGreen);
    const pOut = channelBounds(padRgb, W, H, isRed);
    assert(pIn.count > 0 && pOut.count > 0, `${label}: padded rt and emphasis must both paint`);
    if (vertical) {
      if (under) assert(pOut.maxX < pIn.minX - 2, `${label}: emphasis clears padded left rt`);
      else assert(pOut.minX > pIn.maxX + 2, `${label}: emphasis clears padded right rt`);
    } else {
      if (under) assert(pOut.minY > pIn.maxY + 2, `${label}: emphasis clears padded under rt`);
      else assert(pOut.maxY < pIn.minY - 2, `${label}: emphasis clears padded over rt`);
    }
  }

  // 1d. Opposite-side nested ruby and 3-level nested ruby under line-height: 1 & 5.
  for (const lh of [1, 5]) {
    for (const [innerPos, outerPos] of [['over', 'under'], ['under', 'over']]) {
      const oppRgb = await render(
        `<div id="d"><ruby style="ruby-position:${outerPos}"><ruby style="ruby-position:${innerPos}">H<rt class="in">a</rt></ruby><rt class="out">b</rt></ruby></div>`,
        `div { font: 16px/${lh} TestSerif; color: blue; } .in { color: green; } .out { color: red; }`,
      );
      const bInk = channelBounds(oppRgb, W, H, isBlue);
      const iInk = channelBounds(oppRgb, W, H, isGreen);
      const oInk = channelBounds(oppRgb, W, H, isRed);
      assert(bInk.count > 0 && iInk.count > 0 && oInk.count > 0, `opposite lh=${lh} ${innerPos}/${outerPos}: all layers visible`);
      if (innerPos === 'over') {
        assert(iInk.maxY < bInk.minY && bInk.maxY < oInk.minY, `opposite lh=${lh} over/under ordering`);
      } else {
        assert(oInk.maxY < bInk.minY && bInk.maxY < iInk.minY, `opposite lh=${lh} under/over ordering`);
      }
    }

    const triRgb = await render(
      `<div><ruby><ruby><ruby>H<rt class="r1">a</rt></ruby><rt class="r2">b</rt></ruby><rt class="r3">c</rt></ruby></div>`,
      `div { font: 16px/${lh} TestSerif; ruby-position: over; color: blue; }
       .r1 { color: green; } .r2 { color: black; } .r3 { color: red; }`,
    );
    const r1 = channelBounds(triRgb, W, H, isGreen);
    const r3 = channelBounds(triRgb, W, H, isRed);
    const base = channelBounds(triRgb, W, H, isBlue);
    assert(r3.count > 0 && r1.count > 0 && base.count > 0, `3-level lh=${lh}: all layers visible`);
    assert(r3.maxY < r1.minY && r1.maxY < base.minY, `3-level lh=${lh}: outer r3 strictly above r1 above base`);
  }

  // Marks belong outside the whole stack. Measure actual ink, including
  // sideways-lr where "over" is left but "right" still means right.
  const modes = ['horizontal-tb', 'vertical-rl', 'vertical-lr', 'sideways-rl', 'sideways-lr'];
  const positions = ['over right', 'under left', 'over left', 'under right'];
  const magenta = (r, g, b) => r > g + 16 && b > g + 16;
  const black = (r, g, b) => r === g && g === b && r < 160;
  for (const wm of modes) {
    const horizontal = wm === 'horizontal-tb';
    const reversed = wm === 'sideways-lr';
    let axis = 'X';
    if (horizontal) axis = 'Y';
    const bounds = (rgb, pick) => {
      const ink = channelBounds(rgb, W, H, pick);
      assert(ink.count, `${wm}: missing ${pick.name} ink`);
      return [ink['min' + axis], ink['max' + axis]];
    };
    for (const lh of [0.5, 1, 5]) {
      for (const pos of positions) {
        const label = `${wm}, ${pos}, line-height ${lh}`;
        let low = pos.endsWith('left');
        if (horizontal) low = pos.startsWith('over');
        let rp = 'under', opposite = 'over';
        if (low === (horizontal || reversed)) [rp, opposite] = [opposite, rp];
        const css = `
          div { font: 20px/${lh} TestSerif; writing-mode: ${wm}; color: blue;
                position: relative; left: 36px; top: 36px;
                text-emphasis: circle red; text-emphasis-position: ${pos}; ruby-position: ${rp}; }
          rt { font-size: 8px; color: green }
          .outer { font-size: 24px; color: black; padding: 1px 3px 2px 4px; border: 1px solid silver }
          ruby { padding-inline: 1px; border-inline: 1px solid silver }
          span { text-decoration: underline overline silver }
        `;
        const base = `<ruby style="ruby-position:${rp}"><span>H</span><rt>M</rt></ruby>`;
        for (const inner of [base, `<ruby style="ruby-position:${opposite}">${base}<rt style="color:magenta">M</rt></ruby>`]) {
          const rgb = await render(`<div><ruby>${inner}<rt class="outer">B</rt></ruby></div>`, css);
          const mark = bounds(rgb, isRed);
          const outer = bounds(rgb, black);
          const text = bounds(rgb, isBlue);
          const rows = bounds(rgb, isGreen);
          if (inner !== base) {
            const middle = bounds(rgb, magenta);
            if (low) assert(middle[0] > text[1], label);
            else assert(middle[1] < text[0], label);
          }
          if (low) {
            assert(mark[1] < outer[0] && outer[1] < rows[0] && rows[1] < text[0], label);
          } else {
            assert(mark[0] > outer[1] && outer[0] > rows[1] && rows[0] > text[1], label);
          }
        }
      }
    }

    const alternating = await render(
      '<div><ruby>H<rtc><rt>M</rt></rtc><rtc><rt>B</rt></rtc></ruby></div>',
      `div { font: 20px/5 TestSerif; writing-mode: ${wm}; color: blue; ruby-position: alternate under;
              text-emphasis: circle red; text-emphasis-position: over right }
       rt { color: green } rtc:last-child rt { color: black }`);
    const firstRow = bounds(alternating, isGreen);
    const secondRow = bounds(alternating, black);
    const baseRow = bounds(alternating, isBlue);
    const markRow = bounds(alternating, isRed);
    if (horizontal || reversed) {
      assert(secondRow[1] < baseRow[0] && baseRow[1] < firstRow[0], wm);
    } else {
      assert(firstRow[1] < baseRow[0] && baseRow[1] < secondRow[0], wm);
    }
    if (horizontal) assert(markRow[1] < secondRow[0], wm);
    else assert(markRow[0] > Math.max(firstRow[1], secondRow[1]), wm);

    if (reversed) {
      const pair = await render('<div><ruby>H.<rt>M</rt></ruby></div>',
        'div { font: 20px/5 TestMono; writing-mode: sideways-lr; text-emphasis: circle red }');
      const mark = channelBounds(pair, W, H, isRed);
      const text = channelBounds(pair, W, H, black);
      assert(mark.count && text.count && mark.minY > (text.minY + text.maxY) / 2,
        'sideways-lr: mark belongs to the lower H, not the upper punctuation');
    }

    // Empty annotations have no reach. A round trip through a larger
    // annotation on the same DOM nodes must restore every pixel.
    const css = `div { font: 20px/5 TestSerif; writing-mode: ${wm}; text-emphasis: circle red }
                 rt { color: green } ruby { ruby-position: alternate under }`;
    const empty = await render('<div><ruby>H<rt></rt></ruby></div>', css);
    const bare = await render('<div><ruby>H</ruby></div>', css);
    assert.deepEqual(bounds(empty, isRed), bounds(bare, isRed), `${wm}: empty rt`);
    const first = await render('<div><ruby><ruby>H<rt>M</rt></ruby><rt>B</rt></ruby></div>', css);
    await page.evaluate(() => {
      const ruby = document.querySelector('ruby');
      ruby.style.setProperty('ruby-position', 'over');
      ruby.lastElementChild.style.fontSize = '32px';
    });
    const moved = colors(await page.screenshot(), W, H);
    assert.notDeepEqual(bounds(first, isGreen), bounds(moved, isGreen), `${wm}: resize rt`);
    await page.evaluate(() => {
      const ruby = document.querySelector('ruby');
      ruby.removeAttribute('style');
      ruby.lastElementChild.removeAttribute('style');
    });
    assert(first.equals(colors(await page.screenshot(), W, H)), `${wm}: stale reach after relayout`);
  }

  // 2. text-decoration-thickness fractional rounding (ID 13 independent ink check):
  //    0.3px floors at minimum 1 device px, 2.3px rounds to 2px, 2.7px rounds to 3px.
  for (const line of ['underline', 'line-through', 'overline']) {
    for (const [cssThick, wantH] of [['0.3px', 1], ['2.3px', 2], ['2.7px', 3], ['4px', 4]]) {
      const rgb = await render(
        `<div id="t">MMMMMMMM</div>`,
        `#t { font: 20px/3 TestMono; color: transparent; text-decoration-line: ${line};
              text-decoration-color: red; text-decoration-thickness: ${cssThick};
              text-decoration-skip-ink: none; text-underline-offset: 6px; }`,
      );
      const stripe = channelBounds(rgb, W, H, isRed);
      assert(stripe.count > 0, `${line} ${cssThick}: decoration stripe must be visible`);
      assert.equal(stripe.maxY - stripe.minY + 1, wantH,
        `${line} ${cssThick}: expected ${wantH}px stripe, got ${stripe.maxY - stripe.minY + 1}px`);
    }
  }
  for (const style of ['solid', 'double', 'dotted', 'dashed', 'wavy']) {
    const rgb = await render(
      `<div id="t">Thickness test.</div>`,
      `#t { font: 16px/2 TestSerif; color: transparent; text-decoration: underline ${style} red 2.7px; }`,
    );
    const ink = channelBounds(rgb, W, H, isRed);
    assert(ink.count > 20, `decoration style ${style} at 2.7px must paint visible ink`);
  }

  // 3. text-emphasis punctuation exceptions (ID 14):
  //    All 23 CSS Text Decoration 3 §3.1 exceptions (including compatibility
  //    forms) must get marks; excluded punctuation must get zero marks.
  const includedPunct = [
    '\u0023', '\u0025', '\u0026', '\u0040', '\u00A7', '\u00B6',
    '\u0609', '\u060A', '\u066A', '\u2030', '\u2031', '\u204A',
    '\u204B', '\u2053', '\u303D', '\uFE5F', '\uFE60', '\uFE6A',
    '\uFE6B', '\uFF03', '\uFF05', '\uFF06', '\uFF20',
  ];
  const excludedPunct = ['[', ']', '(', ')', '.', ',', '!', '?', ';', ':'];
  for (const ch of includedPunct) {
    const rgb = await render(
      `<p><span>${ch}</span></p>`,
      `p { font: 24px/3 TestMono; color: transparent; } span { text-emphasis: filled dot red; }`,
    );
    const mark = channelBounds(rgb, W, H, isRed);
    assert(mark.count > 0, `included punctuation U+${ch.codePointAt(0).toString(16).toUpperCase()} must receive emphasis mark`);
  }
  for (const ch of excludedPunct) {
    const rgb = await render(
      `<p><span>${ch}</span></p>`,
      `p { font: 24px/3 TestMono; color: transparent; } span { text-emphasis: filled dot red; }`,
    );
    const mark = channelBounds(rgb, W, H, isRed);
    assert.equal(mark.count, 0, `excluded punctuation ${JSON.stringify(ch)} must not receive emphasis mark`);
  }

  // 4. text-emphasis keyword shapes and custom string (IDs 21-27):
  //    Each filled/open shape matches its literal glyph, sits above the base,
  //    and distinguishes filled from open.
  const shapes = [
    ['dot', '\u2022', '\u25E6'],
    ['circle', '\u25CF', '\u25CB'],
    ['double-circle', '\u25C9', '\u25CE'],
    ['triangle', '\u25B2', '\u25B3'],
    ['sesame', '\uFE45', '\uFE46'],
  ];
  for (const [shape, fullCh, openCh] of shapes) {
    let prevFilled = null;
    for (const [fill, lit] of [['filled', fullCh], ['open', openCh]]) {
      const style = `div { font: 32px/3 TestMono; color: blue; } span { text-emphasis-color: red; text-emphasis-style: ${fill} ${shape}; }`;
      const litStyle = `div { font: 32px/3 TestMono; color: blue; } span { text-emphasis-color: red; text-emphasis-style: "${lit}"; }`;
      const kwRgb = await render(`<div><span>Text</span></div>`, style);
      const litRgb = await render(`<div><span>Text</span></div>`, litStyle);
      const mark = channelBounds(kwRgb, W, H, isRed);
      const base = channelBounds(kwRgb, W, H, isBlue);
      assert(mark.count > 0 && base.count > 0 && mark.maxY < base.minY, `${fill} ${shape}: mark above base`);
      assert(kwRgb.equals(litRgb), `${fill} ${shape}: keyword must match literal U+${lit.codePointAt(0).toString(16).toUpperCase()}`);
      if (fill === 'filled') prevFilled = kwRgb;
      else assert(!kwRgb.equals(prevFilled), `${shape}: open must differ from filled`);
    }
  }
  const defaultDot = await render(`<div><span>Text</span></div>`,
    `div { font: 32px/3 TestMono; color: blue; } span { text-emphasis-color: red; text-emphasis-style: dot; }`);
  const filledDot = await render(`<div><span>Text</span></div>`,
    `div { font: 32px/3 TestMono; color: blue; } span { text-emphasis-color: red; text-emphasis-style: filled dot; }`);
  assert(defaultDot.equals(filledDot), 'dot shorthand must match filled dot');
  const caretRgb = await render(`<div><span>Text</span></div>`,
    `div { font: 32px/3 TestMono; color: blue; } span { text-emphasis-color: red; text-emphasis-style: "^"; }`);
  const caretMark = channelBounds(caretRgb, W, H, isRed);
  const caretBase = channelBounds(caretRgb, W, H, isBlue);
  assert(caretMark.count > 0 && caretMark.maxY < caretBase.minY, 'custom string "^" mark must paint above base');

  await browser.close();
  console.log(`PASS text-decoration-ruby-emphasis (${native ? 'native' : 'node'})`);
} finally {
  host.kill();
  await exited;
}
