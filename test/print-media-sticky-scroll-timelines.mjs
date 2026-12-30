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

async function capturePdfSheets(page, paper = PAPER) {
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
    await pTrans.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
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
    await pTrans.close();
  }

  // 4. Transformed overflow pagination (offset-path & translateY onto page 2; abspos scale stays 1 page).
  {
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
    await pRootScroll.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    assert.equal(await pRootScroll.evaluate(() => getComputedStyle(box).transform), 'matrix(1, 0, 0, 1, 0, 100)');
    const sheets = await capturePdfSheets(pRootScroll);
    assert.equal(sheets.length, 2);
    // Page margin is 48px; inactive root scroll timeline leaves green box at y=48..148 (not 148..248).
    assert.equal(pixelAt(sheets[0], 80, 80), 0x008000, 'root scroll() timeline must be inactive (y=0) in print');
    assert.equal(pixelAt(sheets[0], 80, 180), 0xffffff, 'root scroll() timeline must not apply screen offset in print');
    assert.equal(await pRootScroll.evaluate(() => getComputedStyle(box).transform), 'matrix(1, 0, 0, 1, 0, 100)',
      'root scroll() screen state must be restored after printing');
    await pRootScroll.close();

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
    await pNoneProgress.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    await pNoneProgress.evaluate(() => {
      box.style.animationTimeline = 'none';
      getComputedStyle(box).marginLeft;
    });
    await pNoneProgress.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    const sNone = await capturePdfSheets(pNoneProgress);
    assert.equal(sNone.length, 1);
    // Box starts at x=48px, y=48+60=108px; preserved 50% progress translates +50px -> x=98..148.
    assert.equal(pixelAt(sNone[0], 70, 130), 0xffffff, 'animation-timeline: none must preserve 50% translateX offset');
    assert.equal(pixelAt(sNone[0], 120, 130), 0x008000, 'preserved progress box must print at translateX(50px)');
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
    await pFrame.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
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
