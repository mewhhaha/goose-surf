// Focused offline regression tests for Issue #521:
// print color-scheme media state, sticky positioning and overflow clipping,
// existing CSS transitions in print media, transformed overflow pagination,
// and scroll-driven timelines during print capture.
// Runs on both Node (KS_HOST=) and native (KS_HOST=out/ks-serve) hosts.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';

const { chromium } = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples') + '/')('playwright-core');
const PAPER = {
  width: '5in',
  height: '3in',
  printBackground: true,
  preferCSSPageSize: true,
  margin: { top: '0.5in', right: '0.5in', bottom: '0.5in', left: '0.5in' },
};

const dir = mkdtempSync(join(tmpdir(), 'ks-print-521-'));
let counter = 0;

function parsePPM(buf) {
  const m = /^P6\s+(\d+)\s+(\d+)\s+255\n/.exec(buf.toString('ascii', 0, 64));
  assert(m, 'Expected P6 PPM header');
  const width = Number(m[1]), height = Number(m[2]), offset = m[0].length;
  assert.equal(buf.length, offset + width * height * 3);
  return { width, height, offset, buf };
}

function pixelAt(sheet, x, y) {
  const { width, height, offset, buf } = sheet;
  assert(x >= 0 && x < width && y >= 0 && y < height, `Pixel (${x},${y}) out of ${width}x${height}`);
  return buf.readUIntBE(offset + (y * width + x) * 3, 3);
}

function countColor(sheet, targetRgb) {
  const { offset, buf } = sheet;
  let count = 0;
  for (let i = offset; i < buf.length; i += 3) {
    if (buf.readUIntBE(i, 3) === targetRgb) count++;
  }
  return count;
}

function countNonWhite(sheet) {
  const { offset, buf } = sheet;
  let count = 0;
  for (let i = offset; i < buf.length; i += 3) {
    if (buf.readUIntBE(i, 3) !== 0xffffff) count++;
  }
  return count;
}

function countReddish(sheet) {
  const { offset, buf } = sheet;
  let count = 0;
  for (let i = offset; i < buf.length; i += 3) {
    const r = buf[i], g = buf[i + 1], b = buf[i + 2];
    if (r > 150 && g < 80 && b < 80) count++;
  }
  return count;
}

const nextFrames = page => page.evaluate(() => new Promise(resolve =>
  requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))));

// These vector-only fixtures have a single stream per sheet and no text
// strings. qpdf --check alone doesn't check graphics state operators.
function checkGraphicsState(path, count) {
  const pages = execFileSync('qpdf', ['--show-pages', path], { encoding: 'utf8' });
  const streams = [...pages.matchAll(/content:\s+(\d+) 0 R/g)];
  assert.equal(streams.length, count);
  for (const [, id] of streams) {
    const data = execFileSync('qpdf', ['--show-object=' + id, '--filtered-stream-data', path], { encoding: 'utf8' });
    let depth = 0;
    for (const token of data.split(/\s+/)) {
      if (token === 'q') depth++;
      if (token === 'Q') depth--;
      assert(depth >= 0, 'PDF graphics state underflow');
      if (Number.isFinite(Number(token))) assert(Math.abs(Number(token)) < 10000, 'unexpectedly large PDF operand');
    }
    assert.equal(depth, 0, 'unclosed PDF graphics state');
  }
}

async function capturePdfSheets(page, paper = PAPER, vectorOnly = false) {
  const id = ++counter;
  const pdfPath = join(dir, `doc-${id}.pdf`);
  const prefix = join(dir, `doc-${id}`);
  const pdf = await page.pdf(paper);
  writeFileSync(pdfPath, pdf);
  execFileSync('qpdf', ['--check', pdfPath], { stdio: 'ignore' });
  execFileSync('pdftoppm', ['-r', '96', pdfPath, prefix]);
  const files = readdirSync(dir)
    .filter(f => f.startsWith(`doc-${id}-`) && f.endsWith('.ppm'))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  assert(files.length > 0, 'Expected at least one rasterized sheet');
  if (vectorOnly) checkGraphicsState(pdfPath, files.length);
  return files.map(f => parsePPM(readFileSync(join(dir, f))));
}

const nativeHost = process.env.KS_HOST;
const mode = nativeHost ? 'native' : 'node';
const cmd = nativeHost ? [nativeHost, '--port', '0'] : [process.execPath, 'host/ks-serve.mjs', '--port', '0'];
const host = spawn(cmd[0], cmd.slice(1), { stdio: ['ignore', 'pipe', 'inherit'] });
let browser;

try {
  const lines = createInterface({ input: host.stdout });
  const first = await lines[Symbol.asyncIterator]().next();
  const endpoint = first.value?.match(/ws:\/\/\S+/)?.[0];
  assert(endpoint, 'No CDP endpoint from Surf');
  browser = await chromium.connectOverCDP(endpoint);

  // 1. Color-scheme print media state (<meta name="color-scheme" content="only dark"> vs "dark").
  {
    const makeDoc = content => `<!doctype html>
      <meta charset="utf-8">
      <meta name="color-scheme" content="${content}">
      <style>
        :root { color-scheme: light; }
        body { margin: 0; }
        div { width: 100px; height: 100px; background-color: blue; print-color-adjust: exact; }
        @media (prefers-color-scheme: dark) { div { background-color: purple; } }
      </style>
      <div></div>`;

    const pOnlyDark = await browser.newPage();
    await pOnlyDark.setContent(makeDoc('only dark'));
    const sOnlyDark = await capturePdfSheets(pOnlyDark);
    assert.equal(sOnlyDark.length, 1);
    assert.equal(pixelAt(sOnlyDark[0], 80, 80), 0x800080, 'only dark meta must match prefers-color-scheme: dark in print');
    assert.equal(countColor(sOnlyDark[0], 0x800080), 10000);
    await pOnlyDark.close();

    const pDark = await browser.newPage();
    await pDark.setContent(makeDoc('dark'));
    const sDark = await capturePdfSheets(pDark);
    assert.equal(sDark.length, 1);
    assert.equal(pixelAt(sDark[0], 80, 80), 0x0000ff, 'non-only dark meta must stay light in print');
    assert.equal(countColor(sDark[0], 0x0000ff), 10000);
    assert.equal(await pDark.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches), true,
      'screen matchMedia should match dark for <meta name="color-scheme" content="dark">');

    // Dynamic meta color-scheme updates on screen and explicit print emulation.
    const dyn = await pDark.evaluate(() => {
      const meta = document.querySelector('meta[name="color-scheme"]');
      const out = [];
      for (const value of ['light', 'light dark', 'only dark', 'only light']) {
        meta.content = value;
        out.push(matchMedia('(prefers-color-scheme: dark)').matches);
      }
      meta.remove();
      out.push(matchMedia('(prefers-color-scheme: dark)').matches);
      return out;
    });
    assert.deepEqual(dyn, [false, false, true, false, false], 'dynamic meta color-scheme screen queries');

    const scheme = await browser.newPage();
    await scheme.setContent(makeDoc('light dark').replace('color-scheme: light', 'color-scheme: only dark'));
    await scheme.evaluate(() => { window.query = matchMedia('(prefers-color-scheme: dark)'); });
    for (const [value, screen, print] of [
      ['light dark', false, false], ['only dark', true, true], ['dark', true, false],
      ['dark only', true, true], ['only dark only', false, false], [null, false, false],
    ]) {
      const current = await scheme.evaluate(value => {
        const meta = document.querySelector('meta[name="color-scheme"]');
        if (value) meta.content = value;
        else meta.remove();
        return [query.matches, getComputedStyle(document.querySelector('div')).backgroundColor];
      }, value);
      assert.deepEqual(current, [screen, ['rgb(0, 0, 255)', 'rgb(128, 0, 128)'][Number(screen)]], String(value));
      const [sheet] = await capturePdfSheets(scheme);
      assert.equal(pixelAt(sheet, 80, 80), [0x0000ff, 0x800080][Number(print)], String(value));
      assert.equal(await scheme.evaluate(() => query.matches), screen);
    }
    await scheme.close();

    await pDark.emulateMedia({ media: 'print', colorScheme: 'dark' });
    assert.equal(await pDark.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches), true,
      'explicit dark print emulation must still match prefers-color-scheme: dark');
    await pDark.close();
  }

  // 2. Sticky positioning & overflow clipping in print (nested scroller + root viewport sticky).
  {
    const pSticky = await browser.newPage();
    await pSticky.setContent(`<!doctype html>
      <style>:root { print-color-adjust: exact; } body { margin: 0; }</style>
      <div id="scroller" style="position:relative; width:200px; height:100px; overflow:hidden;">
        <div style="position:absolute; width:1000px;">
          <div style="position:sticky; left:0; height:100px; width:100px; background:green;"></div>
        </div>
        <div style="width:100px; height:100px; background:red;"></div>
      </div>
      <script>document.getElementById('scroller').scrollLeft = 100;</script>`);
    const sheets = await capturePdfSheets(pSticky);
    assert.equal(sheets.length, 1);
    assert.equal(countColor(sheets[0], 0x008000), 10000, 'sticky green box must stay visible in print');
    assert.equal(countReddish(sheets[0]), 0, 'scrolled-off red box must be clipped by overflow:hidden in print');
    await pSticky.close();

    // Root-viewport sticky bottom:0 on page 2 must not jump back onto page 1.
    const pRootSticky = await browser.newPage();
    await pRootSticky.setContent(`<!doctype html>
      <style>:root { print-color-adjust: exact; } body { margin: 0; }</style>
      <div style="height:220px;"></div>
      <div style="position:sticky; bottom:0; width:80px; height:40px; background:green;"></div>`);
    const rs = await capturePdfSheets(pRootSticky);
    assert.equal(rs.length, 2, 'root sticky below page 1 should paginate onto page 2');
    assert.equal(countColor(rs[0], 0x008000), 0, 'root sticky on page 2 must not shift onto page 1');
    assert.equal(countColor(rs[1], 0x008000), 3200, 'root sticky must render on page 2');
    await pRootSticky.close();
  }

  // 3. Existing CSS transitions suppressed in print while keeping @keyframes animations & restoring screen state.
  {
    const pTrans = await browser.newPage();
    await pTrans.setContent(`<!doctype html>
      <style>
        @keyframes moveX { from, to { transform: translateX(60px); } }
        #target {
          transition-duration: 100000s;
          print-color-adjust: exact;
          width: 40px; height: 40px;
          background: green;
          animation: moveX 1s linear infinite;
        }
        #target:not(.print) { color: red; background: red; }
      </style>
      <div id="target">Text</div>
      <script>
        const target = document.getElementById('target');
        target.getBoundingClientRect();
        target.classList.add('print');
      </script>`);
    await nextFrames(pTrans);
    assert.equal(await pTrans.evaluate(() => getComputedStyle(target).color), 'rgb(255, 0, 0)',
      'transition should be active on screen before printing');
    const sheets = await capturePdfSheets(pTrans);
    assert.equal(sheets.length, 1);
    assert.equal(countReddish(sheets[0]), 0, 'active CSS transition must not paint red in print');
    assert(countColor(sheets[0], 0x008000) > 1200, 'destination background must paint green in print (behind black Text glyphs)');
    // Page margin is 48px + body margin 8px = 56px; translateX(60px) places the 40x40 box at x=116..156.
    assert.equal(pixelAt(sheets[0], 70, 70), 0xffffff, '@keyframes animation must still translate box in print');
    assert.equal(pixelAt(sheets[0], 145, 85), 0x008000, '@keyframes animation target position must be green in print');
    assert.equal(await pTrans.evaluate(() => getComputedStyle(target).color), 'rgb(255, 0, 0)',
      'screen transition state must be restored after printing');
    const invalid = { ...PAPER, margin: { ...PAPER.margin, left: '6in' } };
    await assert.rejects(pTrans.pdf(invalid), /content area is empty/);
    await nextFrames(pTrans);
    assert.equal(await pTrans.evaluate(() => getComputedStyle(target).color), 'rgb(255, 0, 0)');
    await pTrans.close();

    const pMedia = await browser.newPage();
    await pMedia.setContent(`<!doctype html>
      <style>
        body { margin: 0 }
        #box { transition: background-color 60s; background: blue; width: 40px; height: 40px }
        #scroller { overflow: scroll; width: 100px; height: 60px }
        @media print { #box { background: green } #scroller { height: 145px } }
      </style>
      <div id="box"></div><div id="scroller"><div style="height:140px"></div></div>
      <script>
        scroller.scrollTop = 70;
        window.events = [];
        document.addEventListener('transitionrun', e => events.push(e.propertyName));
      </script>`);
    const screenState = () => pMedia.evaluate(() =>
      [scroller.scrollTop, getComputedStyle(box).backgroundColor, document.getAnimations().length, window.events]);
    await nextFrames(pMedia);
    const before = await screenState();
    assert.deepEqual(before, [70, 'rgb(0, 0, 255)', 0, []]);
    await assert.rejects(pMedia.pdf(invalid), /content area is empty/);
    await nextFrames(pMedia);
    assert.deepEqual(await screenState(), before);
    const [print] = await capturePdfSheets(pMedia);
    assert.equal(countColor(print, 0x008000), 1600);
    await nextFrames(pMedia);
    assert.deepEqual(await screenState(), before);
    await pMedia.close();
  }

  // 4. Transformed overflow pagination (offset-path & translateY onto page 2; abspos scale stays 1 page).
  {
    const pTransform = await browser.newPage();
    const transform = async (css, paper = PAPER, outer = '') => {
      await pTransform.setContent(`<!doctype html><style>body{margin:0}</style>
        <div style="width:50px;${outer}"><div style="width:50px;height:40px;background:green;${css}"></div></div>`);
      const sheets = await capturePdfSheets(pTransform, paper, true);
      return sheets.map(s => countColor(s, 0x008000));
    };
    assert.deepEqual(await transform('transform:translateY(152px)'), [2000]);
    assert.deepEqual(await transform('transform:translateY(175px)'), [850, 1150]);
    assert.deepEqual(await transform('transform-origin:top left;transform:scaleY(12)'), [9600, 9600, 4800]);
    assert.deepEqual(await transform('transform:translateY(10000000px)'), [0]);
    assert.deepEqual(await transform('opacity:0;transform:translateY(225px)'), [0]);
    assert.deepEqual(await transform('transform:translateY(225px)', { ...PAPER, printBackground: false }), [0]);
    assert.deepEqual(await transform('transform:rotate(-45deg)', PAPER, 'transform:translateY(145px) rotate(45deg)'), [2000]);
    const rotated = await transform('transform:rotate(-45deg)', PAPER,
      'overflow:hidden;transform:translateY(145px) rotate(45deg)');
    assert.equal(rotated.length, 1);
    assert(rotated[0] > 1500 && rotated[0] < 2000);
    assert.deepEqual(await transform('transform-origin:top left;transform:scaleX(10000000)'), [384 * 40]);
    await pTransform.setContent(`<!doctype html><style>body{margin:0}</style>
      <div style="width:50px;height:40px;border-top:4px solid green;transform:translateY(175px)"></div>
      <div style="color:transparent;transform:translateY(200px)">Invisible</div>`);
    const edges = await capturePdfSheets(pTransform);
    assert.deepEqual(edges.map(s => countNonWhite(s)), [200]);
    await pTransform.setContent(`<!doctype html><style>body{margin:0}</style>
      <div style="overflow:hidden;width:60px;height:60px;transform:translateY(170px);border:4px solid black">
        <div style="transform:translateX(20px);overflow:hidden;width:35px;height:48px">
          <div style="transform:translateX(10px);background:red;opacity:.5;width:90px;height:90px"></div>
        </div>
      </div>
      <div style="width:50px;height:40px;background:green;position:relative"></div>
      <div style="break-before:page;width:25px;height:30px;background:blue;margin-left:100px"></div>`);
    const clipped = await capturePdfSheets(pTransform, PAPER, true);
    assert.equal(clipped.length, 2);
    assert.equal(countColor(clipped[0], 0x008000), 2000);
    assert.equal(countColor(clipped[1], 0x0000ff), 750);
    const pink = pixelAt(clipped[0], 85, 230);
    assert.equal(pink >>> 16, 255);
    assert(Math.abs((pink & 255) - 127) <= 1);
    assert.equal(countColor(clipped[0], pink), 25 * 18);
    assert.equal(countColor(clipped[1], pink), 25 * 30);
    assert.equal(countColor(clipped[0], 0), 68 * 4 + 8 * 18);
    assert.equal(countColor(clipped[1], 0), 68 * 4 + 8 * 42);
    await pTransform.close();

    const pOffset = await browser.newPage();
    await pOffset.setContent(`<!-- quirks -->
      <style>
        * { offset-path: path('M 1 7 H 1 V -1 H -1 L 1 0'); }
        #a { offset-anchor: 0px 0px; }
      </style>
      <details id="a">`);
    const sheets = await capturePdfSheets(pOffset);
    assert.equal(sheets.length, 2, 'offset-path overflow should paginate to 2 pages');
    assert.equal(countNonWhite(sheets[0]), 0, 'page 1 is blank when transformed details overflows to page 2');
    assert(countNonWhite(sheets[1]) > 100, 'page 2 must contain transformed details ink');
    await pOffset.close();

    const pAbsScale = await browser.newPage();
    await pAbsScale.setContent(`<style>* { position:absolute; border:3px solid black;
      border-right:none; transform:scale(50); mix-blend-mode:screen }</style>
      <div><div><div><div><div></div></div></div></div></div>`);
    const sAbs = await capturePdfSheets(pAbsScale);
    assert.equal(sAbs.length, 1, 'out-of-flow scaled elements must not create extra overflow pages');
    await pAbsScale.close();
  }

  // 5. Scroll timelines in print: root scroll() inactive, named scroller active + clipped,
  //    animation-timeline: none preserves progress, iframe scroll() stays active.
  {
    const pRootScroll = await browser.newPage();
    await pRootScroll.setContent(`<!doctype html>
      <style>
        @keyframes update { from { transform: translateY(0px); } to { transform: translateY(200px); } }
        html { print-color-adjust: exact; min-height: 100%; padding-bottom: 100px; }
        body { margin: 0; }
        #box { width: 100px; height: 100px; background: green; animation: update 1s linear; animation-timeline: scroll(); }
      </style>
      <div id="box"></div>
      <script>
        const s = document.scrollingElement;
        s.scrollTop = 0.5 * (s.scrollHeight - s.clientHeight);
      </script>`);
    await nextFrames(pRootScroll);
    assert.equal(await pRootScroll.evaluate(() => getComputedStyle(box).transform), 'matrix(1, 0, 0, 1, 0, 100)');
    const sheets = await capturePdfSheets(pRootScroll);
    assert.equal(sheets.length, 2);
    // Page margin is 48px; inactive root scroll timeline leaves green box at y=48..148 (not 148..248).
    assert.equal(pixelAt(sheets[0], 80, 80), 0x008000, 'root scroll() timeline must be inactive (y=0) in print');
    assert.equal(pixelAt(sheets[0], 80, 180), 0xffffff, 'root scroll() timeline must not apply screen offset in print');
    assert.equal(await pRootScroll.evaluate(() => getComputedStyle(box).transform), 'matrix(1, 0, 0, 1, 0, 100)',
      'root scroll() screen state must be restored after printing');
    await pRootScroll.close();

    for (const timeline of ['view()', 'scroll()', 'scroll(root)']) {
      const page = await browser.newPage();
      await page.setContent(`<!doctype html><style>
        @keyframes move { from, to { transform: translateX(60px) } }
        body { margin: 0 } html { min-height: 100%; padding-bottom: 100px }
        #root, #inner { width: 40px; height: 40px; background: green;
          animation: move 1s linear both; animation-timeline: ${timeline} }
        #scroller { width: 120px; height: 80px; overflow: scroll; scrollbar-width: none }
        </style>
        <div id="root"></div><div id="scroller"><div style="height:50px"></div>
        <div id="inner"></div><div style="height:90px"></div></div>
        <script>scroller.scrollTop = 50; document.scrollingElement.scrollTop = 50;</script>`);
      const state = () => page.evaluate(() => [
        scroller.scrollTop, document.scrollingElement.scrollTop, ...[root, inner].map(el => {
          const a = el.getAnimations()[0];
          return [getComputedStyle(el).transform, a.currentTime.value, a.playState];
        }),
      ]);
      await nextFrames(page);
      const before = await state();
      for (const el of before.slice(2)) assert.equal(el[0], 'matrix(1, 0, 0, 1, 60, 0)');
      if (timeline === 'view()') {
        // Throw inside the print hook, then retry in the very same document.
        await page.evaluate(() => {
          Object.defineProperty(document, 'scrollingElement', {
            configurable: true,
            get() {
              if (matchMedia('print').matches) throw new Error('forced print hook failure');
              return document.documentElement;
            },
          });
        });
        await assert.rejects(page.pdf(PAPER), /could not sample print animations/);
        await page.evaluate(() => delete document.scrollingElement);
        await nextFrames(page);
        assert.deepEqual(await state(), before);
      }
      await assert.rejects(page.pdf({ ...PAPER, margin: { left: '6in' } }), /content area is empty/);
      await nextFrames(page);
      assert.deepEqual(await state(), before);
      const [sheet] = await capturePdfSheets(page);
      const row = y => [pixelAt(sheet, 60, y), pixelAt(sheet, 120, y)];
      assert.deepEqual(row(60), [0x008000, 0xffffff], timeline);
      if (timeline === 'scroll(root)') assert.deepEqual(row(100), [0x008000, 0xffffff]);
      else assert.deepEqual(row(100), [0xffffff, 0x008000], timeline);
      await nextFrames(page);
      assert.deepEqual(await state(), before);
      await page.close();
    }

    // Preserved progress when switching from a named scroll-timeline to animation-timeline: none.
    const pNoneProgress = await browser.newPage();
    await pNoneProgress.setContent(`<!doctype html>
      <style>
        @keyframes anim { from { transform: translateX(0px); } to { transform: translateX(100px); } }
        :root { print-color-adjust: exact; timeline-scope: --tl; }
        body { margin: 0; }
        #scroller { scroll-timeline: --tl; overflow: scroll; width: 60px; height: 60px; scrollbar-width: none; }
        #contents { height: 160px; }
        #box { width: 50px; height: 50px; background: green; animation: anim 1s linear; animation-timeline: --tl; }
      </style>
      <div id="scroller"><div id="contents"></div></div>
      <div id="box"></div>
      <script>
        const scroller = document.getElementById('scroller');
        scroller.scrollTop = 0.5 * (scroller.scrollHeight - scroller.clientHeight);
      </script>`);
    await nextFrames(pNoneProgress);
    await pNoneProgress.evaluate(() => {
      box.style.animationTimeline = 'none';
      getComputedStyle(box).marginLeft;
    });
    await nextFrames(pNoneProgress);
    const sNone = await capturePdfSheets(pNoneProgress);
    assert.equal(sNone.length, 1);
    // Box starts at x=48px, y=48+60=108px; preserved 50% progress translates +50px -> x=98..148.
    assert.equal(pixelAt(sNone[0], 70, 130), 0xffffff, 'animation-timeline: none must preserve 50% translateX offset');
    assert.equal(pixelAt(sNone[0], 120, 130), 0x008000, 'preserved progress box must print at translateX(50px)');
    await pNoneProgress.evaluate(() => box.getAnimations()[0].pause());
    await nextFrames(pNoneProgress);
    const held = () => pNoneProgress.evaluate(() => {
      const a = box.getAnimations()[0];
      return [a.playState, a.timeline, getComputedStyle(box).transform];
    });
    const paused = await held();
    assert.deepEqual(paused, ['paused', null, 'matrix(1, 0, 0, 1, 50, 0)']);
    const [pausedSheet] = await capturePdfSheets(pNoneProgress);
    assert.deepEqual(pausedSheet.buf, sNone[0].buf);
    await nextFrames(pNoneProgress);
    assert.deepEqual(await held(), paused);
    await pNoneProgress.close();

    // Overflow:scroll container clips transformed scroll-timeline content outside its scrollport.
    const pClipped = await browser.newPage();
    await pClipped.setContent(`<!doctype html>
      <style>
        :root { print-color-adjust: exact; }
        body { margin: 0; }
        #scroller { overflow: scroll; width: 100px; height: 100px; scrollbar-width: none; }
        #contents { height: 200px; }
        #box { width: 100px; height: 100px; background: green; transform: translateX(50px); }
      </style>
      <div id="scroller"><div id="contents"></div><div id="box"></div></div>
      <script>scroller.scrollTop = 100;</script>`);
    const sClipped = await capturePdfSheets(pClipped);
    assert.equal(sClipped.length, 1);
    assert.equal(countColor(sClipped[0], 0x008000), 0, 'overflow:scroll must clip out-of-viewport transformed children in print');
    await pClipped.close();

    // Subframe root scroll() timeline stays active in print.
    const pFrame = await browser.newPage();
    await pFrame.setContent(`<!doctype html>
      <style>body { margin: 0; }</style>
      <iframe width="200" height="150" style="border:0; display:block;" srcdoc='
        <!doctype html>
        <style>
          @keyframes update { from { transform: translateY(0px); } to { transform: translateY(100px); } }
          html { print-color-adjust: exact; min-height: 100%; padding-bottom: 100px; }
          body { margin: 0; }
          #box { width: 50px; height: 50px; background: green; animation: update 1s linear; animation-timeline: scroll(); }
          #covered { width: 50px; height: 50px; background: red; }
        </style>
        <div id="box"></div>
        <div id="covered"></div>
        <script>
          const s = document.scrollingElement;
          s.scrollTop = 0.5 * (s.scrollHeight - s.clientHeight);
        </script>
      '></iframe>`);
    await pFrame.evaluate(() => new Promise(r => setTimeout(r, 100)));
    await nextFrames(pFrame);
    const sFrame = await capturePdfSheets(pFrame);
    assert.equal(sFrame.length, 1);
    // Inside iframe (origin 48,48), active 50% translateY(50px) shifts green #box over red #covered at y=98..148.
    assert.equal(countReddish(sFrame[0]), 0, 'iframe scroll() timeline must remain active and cover red box in print');
    assert.equal(pixelAt(sFrame[0], 70, 70), 0xffffff, 'iframe green box must be translated away from y=0');
    assert.equal(pixelAt(sFrame[0], 70, 120), 0x008000, 'iframe green box must paint at translateY(50px)');
    await pFrame.close();
  }

  console.log(`print-media-sticky-scroll-timelines (${mode}): all print media, sticky, transition, overflow, and scroll-timeline checks passed`);
} finally {
  await browser?.close();
  host.kill();
  rmSync(dir, { recursive: true, force: true });
}
