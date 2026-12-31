// Print the CSS fragmentation, printing and text trimming references in the rendering selection.
// Compare each browser to its own rendering of the supplied reference.
import { createHash } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { deflateSync } from 'node:zlib';
import assert from 'node:assert/strict';
import { gitRev, loadManifest } from './manifest.mjs';
import { fragments, checkFragments, checkPrintedCase, assertSamePages, bands } from './print-fragments.mjs';

const deps = resolve(process.env.KITESURF_TEST_DEPS ?? join(homedir(), '.cache/kitesurf-goose-deps'));
const { chromium } = createRequire(deps + '/')('playwright-core');
const root = process.env.WPT_SRC ?? join(homedir(), '.cache/kitesurf-wpt/src');
assert.equal(gitRev(root), loadManifest().revisions.wpt, 'Use the pinned WPT checkout');
const cases = (await readFile(new URL('../docs/rendering-checks.tsv', import.meta.url), 'utf8'))
  .split('\n').map(line => line.split('\t')[0])
  .filter(path => /^\/css\/(css-break|css-inline|printing)\/.*-print\.html$/.test(path));
if (cases.length !== 16) throw Error('Check the print selection, expected 16 fixtures');
const inventory = (await readFile(new URL('../docs/issue-wpt-6b154a0.tsv', import.meta.url), 'utf8'))
  .split('\n').filter(row => row.startsWith('#44\t')).map(row => row.split('\t')[1]);
const paper = inventory.filter(path => path.endsWith('-print.html'));
assert.equal(paper.length,15);
assert.deepEqual(cases.filter(path => paper.includes(path)).sort(),paper.sort());
// Use the recorded count for each positive pair, independently of
// agreement between an implementation and its own reference.
const [header, ...history] = (await readFile(new URL('../docs/fragmentation-print.tsv', import.meta.url), 'utf8'))
  .trim().split('\n').map(row => row.split('\t'));
const pageColumn = header.indexOf('d42676a pages');
assert(pageColumn >= 0);
const expectedPages = new Map(history.map(row => [row[0], Number(row[pageColumn].split('/')[0])]));
// The CSS Inline tests are outside the CSS Break report. Each has two
// fragments that meet at a single page boundary.
for (const path of paper) if (path.includes('/text-box-trim/')) expectedPages.set(path, 2);
for (const path of paper) assert(expectedPages.get(path) > 0, path);
const out = await mkdtemp('out/print-checks-');
console.log('PDFs and 96 dpi page images in', out);

async function print(browser, engine, file, name, source, paper) {
  const page = await browser.newPage();
  const prefix = join(out, name);
  try {
    let html = source ?? await readFile(file, 'utf8');
    // Keep an explicit-paper control. Each fixture declaring a size must
    // reproduce every sheet with no dimensions or margins passed by CDP.
    let [width,height] = paper ?? ['8.5in','11in'];
    let margin = '0.5in';
    if (/@page\s*\{\s*size:\s*5in 3in;\s*margin:\s*0\.5in;\s*\}/.test(html)) {
      width = '5in';
      height = '3in';
    } else if (/@page\s*\{\s*size:\s*400px;\s*margin:\s*0;\s*\}/.test(html)) {
      width = height = '400px';
      margin = '0';
    } else if (html.includes('@page')) throw Error('Check page size and margins in ' + file);
    if (html.includes('/fonts/ahem.css')) {
      const font = await readFile(join(root, 'fonts/Ahem.ttf'), 'base64');
      html = html.replace(/<link [^>]*href="\/fonts\/ahem.css"[^>]*>/,
        '<style>@font-face{font-family:Ahem;src:url(data:font/ttf;base64,' + font + ')}</style>');
    }
    await page.setContent(html);
    await page.evaluate(() => document.fonts.ready.then(() => true));
    // Font readiness can precede Chromium's first paint. Let the initial
    // frame finish so both transfers see the same transformed layers.
    if (engine === 'chromium') {
      await page.evaluate(() => new Promise(resolve =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))));
    }
    const screen = paper && await page.screenshot();
    await page.pdf({ path: prefix + '.pdf', width, height, printBackground: true,
      margin: { left: margin, right: margin, top: margin, bottom: margin } });
    const sheets = await raster(name);
    // Playwright uses ReturnAsStream. Print the same fixture through
    // the inline CDP reply and compare every raster, ignoring metadata.
    const session = await page.context().newCDPSession(page);
    try {
      const inches = size => parseFloat(size) / (size.endsWith('px') ? 96 : 1);
      const edge = inches(margin);
      const reply = await session.send('Page.printToPDF', {
        transferMode: 'ReturnAsBase64', printBackground: true,
        paperWidth: inches(width), paperHeight: inches(height),
        marginTop: edge, marginBottom: edge, marginLeft: edge, marginRight: edge,
      });
      if (!reply.data || reply.stream) throw Error('Expected inline PDF data for ' + file);
      await writeFile(prefix + '-inline.pdf', Buffer.from(reply.data, 'base64'));
      const inline = await raster(name + '-inline');
      assertSamePages(sheets, inline, name + ' inline vs streamed');
    } finally { await session.detach(); }
    if (html.includes('@page')) {
      await page.pdf({ path: prefix + '-css.pdf', preferCSSPageSize: true, printBackground: true });
      const css = await raster(name + '-css');
      assertSamePages(sheets, css, name + ' CSS vs explicit paper');
    }
    if (screen) assert(screen.equals(await page.screenshot()), name+' changed screen pixels after printing');
    return sheets;
  } finally { await page.close(); }
}

async function raster(name) {
  const prefix = join(out, name);
  if (process.argv.includes('--check-pdf')) execFileSync('qpdf',['--check', prefix+'.pdf']);
  execFileSync('pdftoppm', ['-r', '96', prefix + '.pdf', prefix]);
  const images = (await readdir(out)).filter(f => f.startsWith(name + '-') && /^\d+\.ppm$/.test(f.slice(name.length + 1)))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  if (!images.length) throw Error('No pages rendered for ' + name);
  return Promise.all(images.map(f => readFile(join(out, f))));
}

// A matched pair of blank pages cannot tell us whether artwork survived.
// Print twice, checking foreground alpha, a print-only URL across a tile
// boundary, selectable text and restoration of the screen presentation.
async function artwork(browser, engine) {
  const page = await browser.newPage();
  try {
    const url = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 4;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = 'rgba(255,0,0,0.5)';
      ctx.fillRect(0,0,4,4);
      return canvas.toDataURL();
    });
    await page.setContent(`<style>
      @page {size: 640px 160px; margin: 0}
      body {margin:0}
      img {display:block; width:32px; height:32px}
      section {position:absolute; left:64px; top:0; display:inline-flex; writing-mode:vertical-rl}
      section span {content:url("${url}"); width:32px; height:32px}
      div {height:48px}
      @media print {div {background-image:url("${url}")}}
    </style><img src="${url}"><div></div>Printed text<section><span></span></section>`);
    for (const printBackground of [true,false]) {
      const name = engine + '-art-' + printBackground;
      const file = join(out,name + '.pdf');
      await page.pdf({path:file, preferCSSPageSize:true, printBackground});
      const images = await raster(name);
      if (images.length !== 1) throw Error('Unexpected page count in ' + name);
      const [ppm] = images;
      const header = /^P6\s+640\s+160\s+255\s/.exec(ppm.toString('ascii',0,64));
      if (!header) throw Error('Unexpected artwork size in ' + name);
      function pixel(x,y,pink) {
        const at = header[0].length + 3 * (640*y + x);
        const [r,g,b] = ppm.subarray(at,at+3);
        if (r < 250 || [g,b].some(c => Math.abs(c - (pink ? 127 : 255)) > 3))
          throw Error(`${name} at ${x},${y} has RGB ${r},${g},${b}`);
      }
      pixel(16,16,true);
      pixel(80,16,true); // CSS replacement images are foreground artwork too.
      for (const x of [0,511,512,639]) pixel(x,50,printBackground);
      const text = execFileSync('pdftotext',[file,'-'],{encoding:'utf8'});
      if (!text.includes('Printed text')) throw Error('Lost text in ' + name);
      if (await page.evaluate(() => getComputedStyle(document.querySelector('div')).backgroundImage !== 'none'))
        throw Error('Print styles leaked to screen in ' + name);
    }
    // Media queries use the requested printable area, even when @page
    // picks a different sheet. CSS viewport units follow the CSS sheet.
    await page.setContent(`<!doctype html><style>
      @page {size:10in; margin:2in}
      @media print and (orientation:landscape) and (width:4in) and (height:2in) {
        p::before {content:"normal"}
      }
      @media print and (aspect-ratio:2/1) and (width:2in) and (height:1in) {
        p::before {content:"scaled"}
      }
    </style><p></p>`);
    const margin = {left:'0.5in', right:'0.5in', top:'0.5in', bottom:'0.5in'};
    for (const [scale,expected] of [[1,'normal'],[2,'scaled']]) {
      const input = await page.pdf({preferCSSPageSize:true, width:'5in', height:'3in', margin, scale});
      const text = execFileSync('pdftotext',['-','-'],{input,encoding:'utf8'}).trim();
      if (text !== expected) throw Error(`${engine} at scale ${scale} expected ${expected}, got ${text}`);
    }
    // Print after a screen capture to catch reuse of screen-sized snapshots.
    // The nested document has its own image, soft mask and media query.
    const inner = `<!doctype html><style>
      body {margin:0} img {display:block;width:32px;height:32px}
      @media print and (width:96px) and (height:64px) {
        body {background:blue}
        body::after {content:"Nested"}
      }
    </style><img src="${url}">`;
    const outer = `<!doctype html><style>
      body {margin:0} iframe {display:block;border:0;width:100%;height:64px}
    </style><iframe src="data:text/html,${encodeURIComponent(inner)}"></iframe>Outer<img style="float:right;opacity:0.5" width="24" height="24" src="${url}">`;
    await page.setContent(`<!doctype html><style>
      @page {size:240px 160px;margin:0}
      body {margin:0} iframe {display:block;border:4px solid green;width:160px;height:96px}
      @media print {iframe {width:96px}}
    </style><iframe srcdoc="${outer.replaceAll('&','&amp;').replaceAll('"','&quot;')}"></iframe>
    <img width="32" height="32" src="${url}">`);
    await page.screenshot();
    const name = engine + '-frames';
    const file = join(out,name + '.pdf');
    await page.pdf({path:file, preferCSSPageSize:true, printBackground:true});
    const text = execFileSync('pdftotext',[file,'-'],{encoding:'utf8'});
    if (!text.includes('Nested') || !text.includes('Outer')) throw Error(name + ' lost frame text ' + text);
    const [ppm] = await raster(name);
    const header = /^P6\s+240\s+160\s+255\s/.exec(ppm.toString('ascii',0,64));
    if (!header) throw Error('Unexpected page size in ' + name);
    for (const [x,y,rgb] of [[16,16,[128,0,127]], [80,16,[0,0,255]], [110,16,[255,255,255]],
                              [88,80,[255,191,191]], [16,116,[255,127,127]]]) {
      const at = header[0].length + 3 * (240*y + x);
      const actual = ppm.subarray(at,at+3);
      if (actual.some((v,i) => Math.abs(v - rgb[i]) > 3)) throw Error(`${name} at ${x},${y} has RGB ${actual.join(',')}`);
    }
    if (await page.locator('iframe').evaluate(el => el.clientWidth) !== 160) throw Error(name + ' lost screen viewport');
    console.log(engine,'print artwork, text, media queries and nested frames passed');
  } finally { await page.close(); }
}

async function fixedMargins(browser, engine) {
  // Standard WPT print geometry with no change to the source documents.
  const paper = ['5in','3in'];
  const file = join(root,'css/css-position/position-fixed-overflow-print');
  const test = await print(browser,engine,file+'.html',engine+'-fixed',undefined,paper);
  const ref = await print(browser,engine,file+'-ref.html',engine+'-fixed-ref',undefined,paper);
  assert.equal(test.length,1);
  assertSamePages(ref,test,engine+' fixed overflow');
  const white = [[0,'ffffff']];
  for (const x of [47,48,239,240,431,432]) {
    const ink = x < 240 ? '800080' : '0000ff';
    const rows = x < 48 || x >= 432 ? white : [...white,[48,ink],[240,'ffffff']];
    assert.deepEqual(bands(test[0],x),[480,288,rows]);
  }
  // The left edge clips the first box. The second stays wholly inside.
  for (const mode of ['horizontal-tb','vertical-lr','vertical-rl']) {
    const source = `<!doctype html><style>
      :root {writing-mode:${mode}; print-color-adjust:exact}
      body {margin:0}
      div {position:fixed; top:32px; left:-16px; width:48px; height:64px; background:blue}
      div + div {left:128px; width:64px; background:green}
    </style><div></div><div></div>`;
    const [sheet,...rest] = await print(browser,engine,mode,engine+'-fixed-'+mode,source,paper);
    assert(sheet && !rest.length,mode+' sheet count');
    // Report the full margin separately. The Chromium PDF clip can
    // leave a one-column antialias fringe under Poppler at 96 dpi.
    const outside = [];
    for (let x=0;x<48;x++) {
      const rows = bands(sheet,x)[2];
      if (rows.some(([,rgb])=>rgb!=='ffffff')) outside.push([x,rows]);
    }
    console.log(engine,mode,'fixed ink in left margin',JSON.stringify(outside));
    if (engine==='goose') {
      assert.deepEqual(outside,[],mode+' left margin');
      const clipped = source.replace('left:-16px; width:48px','left:0; width:32px');
      const control = await print(browser,engine,mode,engine+'-clipped-'+mode,clipped,paper);
      assertSamePages(control,[sheet],mode+' clipped fixed fills');
    }
    for (const x of [48,79,80,175,176,239,240]) {
      const ink = x>=48 && x<80 ? '0000ff' : x>=176 && x<240 ? '008000' : null;
      assert.deepEqual(bands(sheet,x),[480,288,ink ? [...white,[80,ink],[144,'ffffff']] : white],mode+' x='+x);
    }
  }
  console.log(engine,'fixed overflow WPT and in-bounds fills passed');
}

// Margin boxes live on the sheet, outside the document's page-area clip.
// A missing box must differ from a generated box with an empty string.
async function generatedMargins(browser, engine) {
  const page = await browser.newPage();
  const file = join(root,'css/css-page/margin-boxes/content-001-print');
  const options = {width:'5in', height:'3in', printBackground:true, preferCSSPageSize:true,
    margin:{left:'0.5in',right:'0.5in',top:'0.5in',bottom:'0.5in'}};
  async function capture(name, html, repeat=false) {
    const key = engine+'-margin-'+name;
    await page.setContent(html);
    await page.evaluate(() => document.fonts.ready.then(() => true));
    if (engine === 'chromium')
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))));
    const screen = await page.screenshot();
    await page.pdf({...options, path:join(out,key+'.pdf')});
    assert(screen.equals(await page.screenshot()), key+' changed screen pixels after printing');
    const sheets = await raster(key);
    if (repeat) {
      await page.pdf({...options, path:join(out,key+'-again.pdf')});
      assert(screen.equals(await page.screenshot()), key+' changed screen pixels after reprinting');
      assertSamePages(sheets,await raster(key+'-again'),key+' repeat print');
    }
    return {screen, sheets};
  }
  try {
    // Use distinct page markers around an intentionally blank sheet.
    // Cross-check forced breaks on opposite sides of each boundary.
    const book = breaks => `<!doctype html><style>
      @page {size:320px 240px; margin:40px}
      body {margin:0; print-color-adjust:exact}
      div {height:24px; width:80px}
      ${breaks}
      header {background:blue; height:24px}
      footer {background:green; height:24px}
    </style><div><header></header></div><div></div><div><footer></footer></div>`;
    const actual = await capture('blank',book('div+div{break-before:page}'),true);
    const expected = await capture('blank-ref',book('div:not(:last-child){break-after:page}'));
    const pages = actual.sheets;
    assert.equal(pages.length,3);
    assertSamePages(expected.sheets,pages,'margins and blank sheet');
    assert(pages[1].subarray(-320*240*3).every(c=>c===255),'middle sheet must be blank');
    for (const [i,color] of [[0,'0000ff'],[2,'008000']]) {
      const white = [[0,'ffffff']];
      const stripe = [...white,[40,color],[64,'ffffff']];
      for (const x of [40,119]) assert.deepEqual(bands(pages[i],x),[320,240,stripe]);
      for (const x of [39,120]) assert.deepEqual(bands(pages[i],x),[320,240,white]);
    }
    assert.throws(()=>assertSamePages(pages,pages.toReversed(),'reordered'),/sheet 1 has/);
    assert.throws(()=>assertSamePages(pages,[pages[0],pages[2]],'missing blank'),/sheet count/);

    // Distinct in-flow page markers test order and detect accidental
    // reservation of extra space by otherwise ungenerated boxes.
    const markers = rules => `<!doctype html><style>
      @page {size:400px; margin:100px; ${rules}}
      body {margin:0; print-color-adjust:exact}
      div {height:40px; background:blue}
      div+div {break-before:page; background:green}
    </style><div></div><div></div>`;
    const plain = await capture('plain',markers(''));
    const off = await capture('off',markers(`
      @top-left {background:red}
      @top-right {content:none; background:red}
      @bottom-left {content:normal; background:red}`));
    assert(plain.screen.equals(off.screen),engine+' margin rules affected screen');
    assertSamePages(plain.sheets,off.sheets,engine+' non-generating margin rules');
    assert.equal(off.sheets.length,2);
    for (const [i,color] of ['0000ff','008000'].entries())
      assert.deepEqual(bands(off.sheets[i],150),[400,400,[[0,'ffffff'],[100,color],[140,'ffffff']]]);

    // Compare both prints of the same document with independent literal labels.
    const card = css => '<!doctype html><style>body{margin:0;print-color-adjust:exact}'+
      'div{height:40px;background:blue}div+div{break-before:page;background:green}'+css+'</style><div></div><div></div>';
    const top = label => `@top-center {text-align:left;vertical-align:top;content:${label}}`;
    const count = top('"Page " counter(page) " / " counter(pages)');
    async function numbers(name, css, first, second) {
      const literal = n => top(`"Page ${n} / 2"`);
      const result = await capture(name,card(css),true);
      const ref = await capture(name+'-ref',card(`@page{${literal(first)}} @page:left{${literal(second)}}`));
      assert.equal(result.sheets.length,2,name);
      assertSamePages(ref.sheets,result.sheets,engine+' '+name);
      for (const sheet of result.sheets) {
        assert.deepEqual(bands(sheet,0).slice(0,2),[480,288],name);
        const rgb = sheet.subarray(-480*288*3);
        assert(rgb.subarray(0,48*480*3).some(c=>c!==255),name+' missing label');
      }
    }
    await numbers('defaultNumbers',`@page{${count}}`,1,2);
    // Surf retains the previous value on overflow, like its element counters.
    // Chromium 159.0.8154.6 printed 1 and -1 on sheet two in run 50927650087.
    if (engine === 'goose') {
      await numbers('high',`@page{counter-increment:page 1;${count}} @page:first{counter-reset:page 2147483646}`,
        2147483647,2147483647);
      await numbers('low',`@page{counter-increment:page -1;${count}} @page:first{counter-reset:page -2147483647}`,
        -2147483648,-2147483648);

      // A margin set wins over its own reset and increment. Reading the same
      // name twice and then in another margin must not mutate the sheet.
      const labels = (a,b,c) => `@top-left{width:50%;content:${a}}
        @top-right{width:50%;content:${b}} @bottom-center{content:${c}}`;
      const isolated = await capture('scopes',card(`html{counter-reset:folio 10}
        @page{counter-increment:folio;
          @top-left{counter-reset:folio 2;counter-increment:folio;counter-set:folio 7}
          @top-right{counter-increment:folio folio}
          ${labels('counter(folio)','counter(folio) "/" counters(folio,".",decimal)','counter(folio)')}}`),true);
      const literal = await capture('scopes-ref',card(`@page{${labels('"7"','"13/13"','"11"')}}
        @page:left{${labels('"7"','"14/14"','"12"')}}`));
      assert.equal(isolated.sheets.length,2);
      assertSamePages(literal.sheets,isolated.sheets,'isolated margin counters');

      // Compare border-box geometry, text offsets and zero-content sharing
      // against independent flex/grid layouts, including repeat/screen checks.
      for (const id of ['001','002','010']) {
        const key = 'dimensions-'+id+'-print';
        const source = await readFile(join(dirname(file),key+'.html'),'utf8');
        assert(source.includes('<link rel="match" href="'+key+'-ref.html">'));
        const result = await capture(key,source,true);
        const reference = await capture(key+'-ref',await readFile(join(dirname(file),key+'-ref.html'),'utf8'));
        assert.equal(result.sheets.length,1,key);
        assertSamePages(reference.sheets,result.sheets,key);
      }
      const visible = await capture('visibility',`<!doctype html><style>
        @page {size:400px; margin:100px; color:blue; visibility:hidden; background:red;
          @top-left {content:""; background:red; border:solid 4px; width:92px}
          @top-right {content:""; visibility:visible; border:solid 4px; background:yellow}}
        </style>`,true);
      assert.deepEqual(bands(visible.sheets[0],150)[2],[[0,'ffffff']]);
      assert.deepEqual(bands(visible.sheets[0],250)[2],[[0,'0000ff'],[4,'ffff00'],[96,'0000ff'],[100,'ffffff']]);

      // Issue #518 regressions: auto margins, overconstraint, inapplicable
      // properties, generated images/quotes/backgrounds, @page font-face &
      // monospace scaling, viewport units, z-index paint order, and SVG mask
      // coexistence across pages.
      const ahem = await readFile(join(root,'fonts/Ahem.ttf'),'base64');
      const ahemCss = `@font-face{font-family:Ahem;src:url(data:font/ttf;base64,${ahem})}`;
      const greenPng = await page.evaluate(() => {
        const c = document.createElement('canvas');
        c.width = 20; c.height = 20;
        const g = c.getContext('2d');
        g.fillStyle = '#008000';
        g.fillRect(0,0,20,20);
        return c.toDataURL();
      });

      // Auto margins & overconstraint: center auto margins and clamp
      // page-adjacent negative auto margins; ignore trailing margin when
      // overconstrained in LTR/RTL and vertical cross-axis.
      const autoM = await capture('auto-overconstrained',`<!doctype html><style>
        @page {size:400px 300px; margin:60px 100px;
          @top-left-corner {content:""; width:40px; height:20px; margin:auto; background:blue}
          @top-center {content:""; width:80px; height:20px; margin:auto; background:green}
          @bottom-left {content:""; width:120px; margin-left:20px; margin-right:150px; height:40px; margin-top:10px; margin-bottom:50px; background:purple}
          @right-middle {content:""; width:140px; margin-left:auto; margin-right:10px; height:60px; background:orange}}
      </style>`,true);
      assert.deepEqual(bands(autoM.sheets[0],50)[2],[[0,'ffffff'],[20,'0000ff'],[40,'ffffff']]);
      assert.deepEqual(bands(autoM.sheets[0],200)[2],[[0,'ffffff'],[20,'008000'],[40,'ffffff'],[250,'800080'],[290,'ffffff']]);
      assert.deepEqual(bands(autoM.sheets[0],250)[2],[[0,'ffffff']]);
      assert.deepEqual(bands(autoM.sheets[0],350)[2],[[0,'ffffff'],[120,'ffa500'],[180,'ffffff']]);
      assert.deepEqual(bands(autoM.sheets[0],295)[2],[[0,'ffffff']]);

      // The bundled Liberation Serif advances and kern pairs at 18pt,
      // starting 75pt from the left. Include space-A, space-T and space-Y
      // in an ordinary document with no generated margin boxes.
      await capture('body-kerning',`<!doctype html><style>
        @page{size:400px 300px;margin:60px 100px}
        body{margin:0;font:24px serif}
      </style>AV A To W Y`);
      const bodyWords = execFileSync('pdftotext',['-bbox',join(out,engine+'-margin-body-kerning.pdf'),'-'],{encoding:'utf8'});
      assert.deepEqual([...bodyWords.matchAll(/<word xMin="([\d.]+)"/g)].map(m=>Number(m[1])),
        [75,101.86,118.04,140.95,161.45]);

      // Only a literal inside the counter label asks for this font.
      const subset = await capture('font-range',`<!doctype html><style>
        @font-face{font-family:Subset;src:url(data:font/ttf;base64,${ahem});unicode-range:U+0051}
        @page{size:400px 300px;margin:60px 100px;
          @top-left{content:"Q" counter(page);font:20px/1 Subset;color:blue;vertical-align:top}}
      </style>`,true);
      for (const x of [100,110,119]) {
        const ink = bands(subset.sheets[0],x)[2].slice(-2);
        assert.equal(ink[0][1],'0000ff');
        assert.equal(ink[1][0]-ink[0][0],20,'20px Ahem square in counter label');
      }

      // The first allocation splits 200px evenly. Fixing a side to its
      // min/max must give the rest to its neighbor. A capped corner with
      // auto margins is centered in both directions.
      const limits = await capture('limits',`<!doctype html><style>
        @page {size:400px 300px; margin:60px 100px; direction:rtl;
          @top-left {content:""; max-width:40px; background:blue}
          @top-right {content:""; background:green}
          @bottom-left {content:""; min-width:120px; background:blue}
          @bottom-right {content:""; background:green}
          @bottom-left-corner {content:""; margin:auto; max-width:40px; max-height:20px; background:blue}
          @right-top {content:""; max-height:40px; background:blue}
          @right-bottom {content:""; background:green}}
      </style>`,true);
      const column = x => bands(limits.sheets[0],x)[2];
      assert.deepEqual(column(139),[[0,'0000ff'],[60,'ffffff'],[240,'0000ff']]);
      for (const x of [140,219])
        assert.deepEqual(column(x),[[0,'008000'],[60,'ffffff'],[240,'0000ff']]);
      assert.deepEqual(column(220),[[0,'008000'],[60,'ffffff'],[240,'008000']]);
      assert.deepEqual(column(350),[[0,'ffffff'],[60,'0000ff'],[100,'008000'],[240,'ffffff']]);
      for (const x of [30,69]) assert.deepEqual(column(x),[[0,'ffffff'],[260,'0000ff'],[280,'ffffff']]);
      for (const x of [29,70]) assert.deepEqual(column(x),[[0,'ffffff']]);

      await numbers('var-label',`html{--label:"Page " counter(page) " / " counter(pages)}
        @page{${top('var(--label)')}}`,1,2);
      const quoted = await capture('quoted',card(`html{--a:var(--b);--b:var(--a)}
        @page{@top-center{content:var(--a,"Safe")}
          @bottom-left{content:"stale";content:var(--a)}
          @bottom-center{quotes:"[" "]" "(" ")";content:close-quote
            ${'no-open-quote '.repeat(64)}open-quote "N" close-quote ${'no-close-quote '.repeat(64)}
            open-quote "Q" close-quote}}
      `),true);
      const quoteRef = await capture('quoted-ref',card(`@page{@top-center{content:"Safe"}
        @bottom-center{content:"(N)[Q]"}}`));
      assertSamePages(quoteRef.sheets,quoted.sheets,'variable cycle and quote depth');

      // Unusable image and font bytes must settle, preserve the surrounding
      // text, and allow another print with the failed resources cached.
      await capture('failed-resources',`<!doctype html><style>
        @font-face{font-family:Broken;src:url(data:font/ttf;base64,WA==)}
        @page{@top-center{font-family:Broken,serif;content:"OK" url("data:image/png;base64,WA==") "END"}}
      </style>`,true);
      const failedText = execFileSync('pdftotext',[join(out,engine+'-margin-failed-resources.pdf'),'-'],{encoding:'utf8'});
      assert.match(failedText,/OK\s*END/);

      // SVG roots carry their own color and custom property index. Neither
      // may replace the document's root when the temporary styles go away.
      const greenSvg = 'data:image/svg+xml;base64,' + Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" style="color:red;--ink:red"><rect width="20" height="20" fill="green"/></svg>'
      ).toString('base64');
      const svgPages = await capture('svg-root',card(`html{color:blue;--ink:blue}
        @page{size:400px 300px;margin:60px 100px;
          @top-left{content:url("${greenSvg}");vertical-align:top;opacity:0.5}
          @bottom-center{content:"";background:currentColor}}`),true);
      assert.equal(svgPages.sheets.length,2);
      for (const sheet of svgPages.sheets) {
        const [r,g,b] = sheet.subarray(-400*300*3 + (10*400+110)*3);
        assert(Math.abs(r-127)<=1 && Math.abs(g-191)<=1 && b===r, 'half-opacity SVG in margin');
        assert.deepEqual(bands(sheet,180)[2].at(-1),[240,'0000ff']);
      }

      // Inapplicable properties (display:none, position:absolute, float,
      // transform) must not suppress or move margin boxes; viewport units
      // resolve against default page box size (5in x 3in = 480px x 288px).
      const inapp = await capture('inapplicable-vw',`<!doctype html><style>
        @page {size:400px 300px; margin:60px 100px;
          @top-left {content:""; width:10vw; height:10vh; background:green;
            display:none; position:absolute; top:99px; left:99px; float:right; transform:translate(80px,80px)}}
      </style>`,true);
      assert.deepEqual(bands(inapp.sheets[0],147)[2],[[0,'ffffff'],[31,'008000'],[60,'ffffff']]);
      assert.deepEqual(bands(inapp.sheets[0],149)[2],[[0,'ffffff']]);

      // Generated content: custom quotes, background-image, inline url() image,
      // and @page-only @font-face (Ahem) + vertical-rl intrinsic sizing.
      const genContent = await capture('gen-content-font',`<!doctype html><style>
        ${ahemCss}
        @page {size:400px 300px; margin:60px 100px; font:16px/1 Ahem;
          @top-left {content:url("${greenPng}"); vertical-align:top; text-align:left}
          @top-right {content:""; width:40px; height:40px; background-image:url("${greenPng}"); vertical-align:top}
          @bottom-left {content:open-quote "OK" close-quote; quotes:"[" "]"; font-family:serif; font-size:16px; color:black}
          @right-middle {writing-mode:vertical-rl; content:"XX"; color:blue; background:yellow}}
      </style>`,true);
      const topLeftCol = bands(genContent.sheets[0],110)[2];
      assert.deepEqual(topLeftCol.slice(0,2),[[0,'008000'],[20,'ffffff']]);
      assert(topLeftCol.some(([y,c]) => y >= 240 && c !== 'ffffff'), 'expected @bottom-left [OK] ink');
      assert.deepEqual(bands(genContent.sheets[0],280)[2],[[0,'ffffff'],[20,'008000'],[60,'ffffff']]);
      const rightMid = bands(genContent.sheets[0],350)[2];
      assert(rightMid.some(([,c]) => c === '0000ff'), 'vertical-rl Ahem ink missing in @right-middle');
      const genText = execFileSync('pdftotext',[join(out,engine+'-margin-gen-content-font.pdf'),'-'],{encoding:'utf8'});
      assert(genText.includes('[OK]'), 'expected custom quotes [OK] in margin box, got: '+genText);

      // @page monospace relative font-size (13/16 base) and default alignment.
      const monoRef = await capture('mono-align-ref',`<!doctype html><style>
        @page {size:400px 200px; margin:0}
        body {margin:0; font-family:monospace; font-size:0.7em}
        .box {position:absolute; left:100px; top:0; width:200px; height:60px; display:flex; align-items:center; justify-content:center}
      </style><div class="box">ALIGN</div>`);
      const monoTest = await capture('mono-align',`<!doctype html><style>
        @page {size:400px 200px; margin:60px 100px; font-family:monospace; font-size:0.7em;
          @top-center {content:"ALIGN"}}
      </style>`,true);
      assertSamePages(monoRef.sheets,monoTest.sheets,'@page monospace 0.7em alignment');

      // Paint order: @page bg -> negative-z margin box -> document canvas/body
      // -> auto/0 margin boxes (clockwise) -> positive-z margin box.
      const paintOrd = await capture('paint-order',`<!doctype html><style>
        @page {size:400px 300px; margin:60px 100px; background:red;
          @top-left {content:""; z-index:-1; margin-left:-40px; margin-bottom:-40px; width:200px; height:100px; background:purple}
          @top-center {content:""; z-index:0; margin-left:-100px; width:100px; height:60px; background:blue}
          @top-right {content:""; z-index:2; margin-left:-150px; width:100px; height:60px; background:green}}
        html {background:white}
        body {margin:0}
      </style>`,true);
      // Left margin overhang (x=80): negative-z purple paints above @page red.
      assert.deepEqual(bands(paintOrd.sheets[0],80)[2],[[0,'800080'],[100,'ff0000']]);
      // x=150: z-index:0 blue covers purple in top margin; white html covers purple in page area.
      assert.deepEqual(bands(paintOrd.sheets[0],150)[2],[[0,'0000ff'],[60,'ffffff'],[240,'ff0000']]);
      // x=220: z-index:2 green wins over purple & page bg in top margin.
      assert.deepEqual(bands(paintOrd.sheets[0],220)[2],[[0,'008000'],[60,'ffffff'],[240,'ff0000']]);

      // Multi-page document combining margin boxes with a fixed SVG mask-image
      // must keep SVG styles intact across pages when margin arenas reset.
      const maskSvg = 'data:image/svg+xml;base64,' + Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" style="color:red;--ink:red"><rect width="24" height="24" fill="black"/></svg>'
      ).toString('base64');
      const masked = await capture('margin-plus-svg-mask',`<!doctype html><style>
        html {color:blue;--ink:blue}
        @page {size:300px 200px; margin:40px; @top-center {content:"Page " counter(page); background:yellow}
          @bottom-center {content:""; background:currentColor}}
        body {margin:0; print-color-adjust:exact}
        .m {position:fixed; right:0; bottom:0; width:24px; height:24px; background:blue; mask-image:url(${maskSvg})}
      </style><div class="m"></div><div>P1</div><div style="break-before:page">P2</div>`,true);
      assert.equal(masked.sheets.length,2,'margin + fixed SVG mask page count');
      for (const sheet of masked.sheets) {
        assert.deepEqual(bands(sheet,245)[2].at(-1),[136,'0000ff'],'fixed SVG mask on every page');
        assert.deepEqual(bands(sheet,150)[2].at(-1),[160,'0000ff'],'document color after SVG mask');
      }

      // An out-of-range increment is ignored before applying the next step.
      // Repeat the job to detect accidental retention of its root seed.
      await numbers('namedHigh',`html{counter-reset:folio 2147483647}
        @page{counter-increment:folio 1 folio -1;
          ${top('"Page " counter(folio) " / " counters(pages,".")')}}`,2147483646,2147483646);
    }

    // A static Grid reference places real text in the same 4em bands
    // without using generated content. 006 and 007 reuse 005's reference.
    for (const id of ['004','005','006','007','008','009','010','011','012','013']) {
      const key = 'content-'+id+'-print';
      const html = await readFile(join(dirname(file),key+'.html'),'utf8');
      const refId = id==='006' || id==='007' ? '005' : id;
      const href = 'content-'+refId+'-print-ref.html';
      assert(html.includes('<link rel="match" href="'+href+'">'));
      const scoped = Number(id)>=10;
      const result = await capture(key,html,scoped);
      const reference = await capture(key+'-ref',await readFile(join(dirname(file),href),'utf8'));
      const four = Number(id)>=8;
      assert.equal(result.sheets.length,four ? 4 : 3,key);
      assertSamePages(reference.sheets,result.sheets,engine+' '+key);
      // Guard against shared blank labels, including :first suppression.
      for (const [i,sheet] of result.sheets.entries()) {
        assert.deepEqual(bands(sheet,0).slice(0,2),[480,288],key);
        const rgb = sheet.subarray(-480*288*3);
        const hasInk = y => rgb.subarray(y*480*3,(y+64)*480*3).some(c=>c!==255);
        const numbered = id==='004' || i>0;
        assert.equal(hasInk(0),scoped ? id!=='010' : four ? i===0 : numbered,key+' header '+(i+1));
        assert.equal(hasInk(224),four || numbered,key+' footer '+(i+1));
      }
    }

    await page.setContent('<!doctype html>');
    const blank = await page.screenshot();
    const test = await capture('content',await readFile(file+'.html','utf8'));
    const ref = await capture('reference',await readFile(file+'-ref.html','utf8'));
    assert(blank.equals(test.screen),engine+' generated margin content on screen');
    assert.equal(ref.sheets.length,1);
    assertSamePages(ref.sheets,test.sheets,engine+' generated margin content');
    for (const [left,color] of [[100,'ff69b4'],[200,'ffff00']]) {
      assert.deepEqual(bands(test.sheets[0],left+80),[400,400,[[0,color],[100,'ffffff'],[300,'ffff00']]]);
      // Detect missing glyphs even if the reference also loses generated text.
      const rgb = test.sheets[0].subarray(-400*400*3);
      let ink = false;
      for (let y=0; y<100 && !ink; y++) for (let x=left; x<left+100; x++)
        if (rgb.readUIntBE(3*(400*y+x),3) === 0) ink = true;
      assert(ink,engine+' missing text at '+left);
    }
  } finally { await page.close(); }
}

// Contracts 157633783369: this Chromium PDF/reference pair differs in one
// scanline under our 96 dpi Poppler harness. This is a pinned observation,
// not an expected CSS result. Require it exactly, including the white source.
function chromiumColumnPages(version, ref, test) {
  assert.equal(version,'159.0.8154.6');
  assert.equal(ref.length,3);
  for (const image of [...ref,...test])
    assert.deepEqual(bands(image,0).slice(0,2),[480,288],'paged column dimensions');
  const second = Buffer.from(ref[1]);
  const start = second.length - 480*288*3 + (47*480+56)*3;
  const end = start + (424-56)*3;
  assert(second.subarray(start,end).every(byte=>byte===255),'expected white reference row');
  second.fill(Buffer.from('90ee90','hex'),start,end);
  const compare = pages => assertSamePages([ref[0],second,ref[2]],pages,'Chromium paged columns');
  compare(test);

  // Same count with the wrong colour or position must fail, as must a
  // missing row or a single extra pixel just beyond its right edge.
  for (const change of [
    image => { image[start+3] ^= 1; },
    image => image.copyWithin(start+3,start,end).fill(255,start,start+3),
    image => image.fill(255,start,end),
    image => { image[end] ^= 1; },
  ]) {
    const wrong = Buffer.from(test[1]);
    change(wrong);
    assert.throws(()=>compare([test[0],wrong,test[2]]),/sheet 2 has \d+ differing/);
  }
  console.log('Chromium print interop diagnostic',version,'sheet 2 [56,424) y=47 90ee90 vs ffffff');
}

// After the spanner, the pink column pair crosses a sheet boundary.
// Its gutter must survive both fragments, as in the independent blocks.
async function pagedColumns(browser, engine) {
  const dir = join(root,'css/css-multicol');
  const name = 'column-balancing-paged-001-print';
  const source = await readFile(join(dir,name+'.html'),'utf8');
  assert(source.includes('<link rel="match" href="'+name+'-ref.html">'));
  const paper = ['5in','3in'];
  const test = await print(browser,engine,join(dir,name+'.html'),engine+'-columns',source,paper);
  const ref = await print(browser,engine,join(dir,name+'-ref.html'),engine+'-columns-ref',undefined,paper);
  // Report the complete pair before the first strict failure. Keep all bytes local.
  const digest = bytes => createHash('sha256').update(bytes).digest('hex');
  const pdfHash = async suffix => digest(await readFile(join(out,engine+'-columns'+suffix+'.pdf')));
  console.log(engine,name,'test/ref PDF SHA256',await pdfHash(''),await pdfHash('-ref'));
  for (let i=0;i<Math.max(test.length,ref.length);i++) {
    const a = test[i], b = ref[i];
    const describe = img => img && [...bands(img,0).slice(0,2),digest(img)];
    const row = {sheet:i+1,test:describe(a),ref:describe(b)};
    if (a && b && row.test[0]===row.ref[0] && row.test[1]===row.ref[1]) {
      const [w,h] = row.test;
      const rgb = a.subarray(-w*h*3), want = b.subarray(-w*h*3);
      const sample = p => [p%w,Math.floor(p/w),rgb.toString('hex',p*3,p*3+3),want.toString('hex',p*3,p*3+3)];
      let left=w,top=h,right=0,bottom=0,last;
      row.pixels = 0;
      for (let p=0;p<w*h;p++) {
        if (rgb.readUIntBE(p*3,3)===want.readUIntBE(p*3,3)) continue;
        const x=p%w, y=Math.floor(p/w);
        row.first ??= sample(p);
        last=p;
        left=Math.min(left,x); top=Math.min(top,y);
        right=Math.max(right,x+1); bottom=Math.max(bottom,y+1);
        row.pixels++;
      }
      if (row.pixels) row.boundsExclusive=[left,top,right,bottom];
      if (row.pixels>1) row.last=sample(last);
    }
    console.log(engine,name,JSON.stringify(row));
  }
  assert.equal(test.length,3);
  if (engine==='chromium') {
    chromiumColumnPages(browser.version(),ref,test);
    // The extra green row must not stand in for a real gutter.
    assert(bands(ref[1],235)[2].some(([,color])=>color==='90ee90'),'missing reference gutter');
  } else assertSamePages(ref,test,engine+' '+name);
  for (const sheet of test.slice(1)) {
    // Sample inside the gap, clear of the central column rule.
    assert(bands(sheet,235)[2].some(([,color])=>color==='90ee90'),engine+' missing column gutter');
  }
}

// CSS2 pagination. The references use forced breaks instead of avoidance.
async function nestedKeeps(browser, engine) {
  const dir = join(root,'css/CSS2/pagination');
  const paper = ['5in','3in'];
  const refs = new Map();
  const render = (file,html) => print(browser,engine,join(dir,file),engine+'-'+basename(file,'.html'),html,paper);
  for (const id of ['block-6','block-10','block-11','block-12','block-13','float-2','float-3','float-4']) {
    const [kind,n] = id.split('-');
    const file = kind+'-page-break-inside-avoid-'+n+'-print.html';
    const ref = id==='float-2' ? 'float-page-break-inside-avoid-2-print-ref.html'
      : 'block-page-break-inside-avoid-'+(id==='block-13'?'8-':'')+'print-ref.html';
    const html = await readFile(join(dir,file),'utf8');
    assert(html.includes('<link rel="match" href="'+ref+'">'),file);
    if (!refs.has(ref)) refs.set(ref,await render(ref));
    const sheets = await render(file,html);
    assert.equal(sheets.length,id==='block-13'?3:2,file);
    assertSamePages(refs.get(ref),sheets,engine+' '+file);
  }

  // Both floats continue onto sheet two. The earlier one ends there,
  // so only sheet three loses its inset. Keep padding and margin intact.
  const continued = `<!doctype html><style>
    @page {size:5in 3in; margin:0.5in;}
    body {margin:0; padding-left:16px; print-color-adjust:exact}
    div {float:left; background:green; width:48px; height:240px}
    div+div {width:64px; height:432px; margin-left:8px; background:blue}
  </style><div></div><div></div>`;
  const pages = await render('continued-floats.html',continued);
  const stripe = (color,end) => [[0,'ffffff'],[48,color],[end,'ffffff']];
  const green = stripe('008000',240), blue = stripe('0000ff',240);
  const tail = stripe('0000ff',96), blank = [[0,'ffffff']];
  assert.deepEqual(pages.map(page=>[71,72,135,136,150].map(x=>bands(page,x)[2])),[
    [green,green,blue,blue,blue],
    [stripe('008000',96),stripe('008000',96),blue,blue,blue],
    [blank,tail,tail,blank,blank],
  ],engine+' continued floats');

  // Both sections exceed a fresh sheet. The inner one must split too,
  // keeping the smaller pair intact and pushing the trailing marker forward.
  const progress = `<!doctype html><style>
    @page {size:5in 3in; margin:0.5in;}
    body {margin:0; print-color-adjust:exact}
    section {break-inside:avoid}
    header {height:64px; background:blue}
    div {height:96px; background:green}
    div+div {background:purple}
    footer {height:48px; background:yellow}
  </style><section><section><header></header><section><div></div><div></div></section></section></section><footer></footer>`;
  const sheets = await render('oversized-inner.html',progress);
  assert.deepEqual(sheets.map(sheet=>bands(sheet,100)),[
    [480,288,[[0,'ffffff'],[48,'0000ff'],[112,'ffffff']]],
    [480,288,[[0,'ffffff'],[48,'008000'],[144,'800080'],[240,'ffffff']]],
    [480,288,[[0,'ffffff'],[48,'ffff00'],[96,'ffffff']]],
  ],engine+' oversized inner group');

  // Issue #517: oversized kept IFC blocks break before themselves when
  // preceded by flow on the current sheet, then split across fresh sheets.
  const oversizedIfc = `<!doctype html><style>
    @page {size:5in 3in; margin:0.5in;}
    body {margin:0; print-color-adjust:exact}
    div {height:96px; width:96px; background:green}
    p {margin:0; height:240px; width:96px; page-break-inside:avoid; background:blue}
    p+p {background:purple}
  </style><div></div><p>A</p><p>B</p>`;
  assert.deepEqual((await render('oversized-ifc-block.html',oversizedIfc)).map(s=>bands(s,100)[2]),[
    [[0,'ffffff'],[48,'008000'],[144,'ffffff']],
    [[0,'ffffff'],[48,'0000ff'],[240,'ffffff']],
    [[0,'ffffff'],[48,'0000ff'],[96,'ffffff']],
    [[0,'ffffff'],[48,'800080'],[240,'ffffff']],
    [[0,'ffffff'],[48,'800080'],[96,'ffffff']],
  ],engine+' oversized kept IFC block');

  // Oversized kept float preceded by content breaks onto a fresh sheet, and
  // kept floats inside IFC blocks move so earlier lines are not indented.
  const oversizedFloat = `<!doctype html><style>
    @page {size:5in 3in; margin:0.5in;}
    body {margin:0; print-color-adjust:exact}
    div {height:96px; width:96px; background:green}
    aside {float:left; width:96px; height:240px; page-break-inside:avoid; background:blue}
  </style><div></div><aside></aside>`;
  assert.deepEqual((await render('oversized-kept-float.html',oversizedFloat)).map(s=>bands(s,100)[2]),[
    [[0,'ffffff'],[48,'008000'],[144,'ffffff']],
    [[0,'ffffff'],[48,'0000ff'],[240,'ffffff']],
    [[0,'ffffff'],[48,'0000ff'],[96,'ffffff']],
  ],engine+' oversized kept float');

  const ifcFloat = `<!doctype html><style>
    @page {size:5in 3in; margin:0.5in;}
    body {margin:0; font-size:0; print-color-adjust:exact}
    header {height:120px; width:96px; background:green}
    section {height:120px}
    aside {float:left; width:40px; height:120px; page-break-inside:avoid; background:blue}
    span {display:inline-block; width:24px; height:24px; background:purple}
  </style><header></header><section><aside></aside><span></span></section>`;
  const ifcFloatPages = await render('ifc-kept-float.html',ifcFloat);
  assert.deepEqual(ifcFloatPages.map(s=>bands(s,56)[2]),[
    [[0,'ffffff'],[48,'008000'],[168,'800080'],[192,'ffffff']],
    [[0,'ffffff'],[48,'0000ff'],[168,'ffffff']],
  ],engine+' kept float inside IFC container');

  // First kept row group (thead/tbody/tfoot) with no top caption moves the
  // whole table instead of leaving outer borders on sheet 1.
  for (const tag of ['thead','tbody','tfoot']) {
    const html = `<!doctype html><style>
      @page {size:5in 3in; margin:0.5in;}
      body {margin:0; print-color-adjust:exact}
      header {height:96px; width:96px; background:green}
      table {border-spacing:0; border:2px solid black}
      td {padding:0}
      ${tag} {page-break-inside:avoid}
      div {width:96px; height:216px; background:blue}
    </style><header></header><table><${tag}><tr><td><div></div></td></tr></${tag}></table>`;
    assert.deepEqual((await render('rowgroup-'+tag+'.html',html)).map(s=>bands(s,100)[2]),[
      [[0,'ffffff'],[48,'008000'],[144,'ffffff']],
      [[0,'ffffff'],[48,'000000'],[50,'0000ff'],[240,'ffffff']],
      [[0,'ffffff'],[48,'0000ff'],[74,'000000'],[76,'ffffff']],
    ],engine+' first kept '+tag+' moves whole table');
  }

  // A forced break inside a kept row group limits avoidance to the rows before it.
  const rowgroupForced = `<!doctype html><style>
    @page {size:5in 3in; margin:0.5in;}
    body {margin:0; print-color-adjust:exact}
    header {height:64px; width:96px; background:green}
    table {border-spacing:0}
    td {padding:0}
    tbody {page-break-inside:avoid}
    tr+tr {page-break-before:always}
    .a {width:96px; height:64px; background:blue}
    .b {width:96px; height:64px; background:purple}
  </style><header></header><table><tbody><tr><td><div class="a"></div></td></tr><tr><td><div class="b"></div></td></tr></tbody></table>`;
  assert.deepEqual((await render('rowgroup-forced-inside.html',rowgroupForced)).map(s=>bands(s,100)[2]),[
    [[0,'ffffff'],[48,'008000'],[112,'0000ff'],[176,'ffffff']],
    [[0,'ffffff'],[48,'800080'],[112,'ffffff']],
  ],engine+' kept row group with later forced row break');

  // Forced row breaks propagate from the first row and execute inside a kept table.
  const keptTableForced = `<!doctype html><style>
    @page {size:5in 3in; margin:0.5in;}
    body {margin:0; print-color-adjust:exact}
    header {height:96px; width:96px; background:green}
    table {border-spacing:0; page-break-inside:avoid}
    tr {page-break-before:always}
    td {padding:0}
    div {width:96px; height:32px}
  </style><header></header><table>
    <tr><td><div style="background:blue"></div></td></tr>
    <tr><td><div style="background:purple"></div></td></tr>
    <tr><td><div style="background:yellow"></div></td></tr>
  </table>`;
  assert.deepEqual((await render('kept-table-forced-rows.html',keptTableForced)).map(s=>bands(s,100)[2]),[
    [[0,'ffffff'],[48,'008000'],[144,'ffffff']],
    [[0,'ffffff'],[48,'0000ff'],[80,'ffffff']],
    [[0,'ffffff'],[48,'800080'],[80,'ffffff']],
    [[0,'ffffff'],[48,'ffff00'],[80,'ffffff']],
  ],engine+' kept table with forced row breaks');

  // Oversized kept table with caption and oversized kept inline-table break onto sheet 2.
  const keptTableCaption = `<!doctype html><style>
    @page {size:5in 3in; margin:0.5in;}
    body {margin:0; print-color-adjust:exact}
    header {height:64px; width:96px; background:green}
    table {border-spacing:0; page-break-inside:avoid}
    td {padding:0}
    caption div {width:96px; height:96px; background:purple}
    td div {width:96px; height:144px; background:blue}
  </style><header></header><table><caption><div></div></caption><tr><td><div></div></td></tr></table>`;
  assert.deepEqual((await render('kept-table-caption.html',keptTableCaption)).map(s=>bands(s,100)[2]),[
    [[0,'ffffff'],[48,'008000'],[112,'ffffff']],
    [[0,'ffffff'],[48,'800080'],[144,'0000ff'],[240,'ffffff']],
    [[0,'ffffff'],[48,'0000ff'],[96,'ffffff']],
  ],engine+' oversized kept table with caption');

  const keptInlineTable = `<!doctype html><style>
    @page {size:5in 3in; margin:0.5in;}
    body {margin:0; font-size:0; print-color-adjust:exact}
    header {height:96px; width:96px; background:green}
    table {display:inline-table; border-spacing:0; page-break-inside:avoid}
    td {padding:0}
    .a {width:96px; height:192px; background:blue}
    .b {width:96px; height:48px; background:purple}
  </style><header></header><table><tr><td><div class="a"></div></td></tr><tr><td><div class="b"></div></td></tr></table>`;
  assert.deepEqual((await render('kept-inline-table.html',keptInlineTable)).map(s=>bands(s,100)[2]),[
    [[0,'ffffff'],[48,'008000'],[144,'ffffff']],
    [[0,'ffffff'],[48,'0000ff'],[240,'ffffff']],
    [[0,'ffffff'],[48,'800080'],[96,'ffffff']],
  ],engine+' oversized kept inline-table');

  // Check visible paint and the following sibling, not just page counts.
  const fragmentation = async (name,body,expected) => {
    const html = `<!doctype html><style>
      @page {size:5in 3in; margin:0.5in;}
      body {margin:0; print-color-adjust:exact}
      header {height:120px; background:green}
      table {border-spacing:0} td {padding:0}
      .b,.p,.y {width:96px; height:64px}
      .b {background:blue} .p {background:purple} .y {background:yellow}
      .keep {break-inside:avoid} .force {break-before:page}
      aside {float:left} footer {clear:both}
    </style>${body}`;
    const pages = await render(name+'.html',html);
    assert.deepEqual(pages.map(s=>bands(s,100)[2]),expected,engine+' '+name);
  };
  const b64 = stripe('0000ff',112), p64 = stripe('800080',112);
  const lead = stripe('008000',168);
  const pair = '<div class="b"></div><div class="p force"></div>';
  await fragmentation('nested-forced-block',
    `<section class="keep"><section class="keep">${pair}</section></section>`,[b64,p64]);
  await fragmentation('nested-forced-cell',
    `<table class="keep"><tr><td><section class="keep">${pair}</section></td></tr></table>`,[b64,p64]);
  await fragmentation('forced-float-clearance',
    `<header style="height:96px"></header><aside class="keep">${pair}</aside><footer class="y"></footer>`,[
      [[0,'ffffff'],[48,'008000'],[144,'0000ff'],[208,'ffffff']],
      [[0,'ffffff'],[48,'800080'],[112,'ffff00'],[176,'ffffff']],
    ]);
  await fragmentation('float-in-kept-wrapper',
    '<header></header><section class="keep"><aside class="b keep" style="height:120px"></aside></section><footer class="p"></footer>',[
      lead,[[0,'ffffff'],[48,'0000ff'],[168,'800080'],[232,'ffffff']],
    ]);
  await fragmentation('float-after-moved-block',
    `<header></header><div class="y keep" style="height:96px"></div>
    <aside class="b keep" style="height:144px"></aside><footer class="p"></footer>`,[
      lead,stripe('ffff00',144),[[0,'ffffff'],[48,'0000ff'],[192,'800080'],[240,'ffffff']],stripe('800080',64),
    ]);
  await fragmentation('nested-oversized-float',
    `<header style="height:96px"></header><section><aside class="b keep" style="height:240px"></aside></section>
    <footer class="p"></footer>`,[
      stripe('008000',144),blue,[[0,'ffffff'],[48,'0000ff'],[96,'800080'],[160,'ffffff']],
    ]);
  const bottom = '<caption class="y" style="caption-side:bottom"></caption>';
  await fragmentation('forced-table-with-caption',
    `<header></header><section class="keep"><table class="keep">${bottom}
      <tr><td class="b"></td></tr><tr class="force"><td class="p"></td></tr>
    </table></section>`,[
      [[0,'ffffff'],[48,'008000'],[168,'0000ff'],[232,'ffffff']],
      [[0,'ffffff'],[48,'800080'],[112,'ffff00'],[176,'ffffff']],
    ]);
  await fragmentation('break-before-bottom-caption',
    `<table class="keep">${bottom}<tr style="break-after:page"><td class="b"></td></tr></table>`,
    [b64,stripe('ffff00',112)]);
  const head = '<thead><tr><td class="y" style="height:24px"></td></tr></thead>';
  const foot = '<tfoot><tr><td style="background:red;height:24px"></td></tr></tfoot>';
  const bodyRows = '<tbody class="keep"><tr><td class="b"></td></tr><tr><td class="p"></td></tr></tbody>';
  const whole = [[0,'ffffff'],[48,'ffff00'],[72,'0000ff'],[136,'800080'],[200,'ff0000'],[224,'ffffff']];
  await fragmentation('keep-header-and-body',
    `<header style="height:64px"></header><table>${head}${bodyRows}${foot}</table>`,[stripe('008000',112),whole]);
  await fragmentation('keep-between-repeated-bands',
    `<table>${head}<tbody><tr><td class="p" style="height:96px"></td></tr></tbody>${bodyRows}${foot}</table>`,[
      [[0,'ffffff'],[48,'ffff00'],[72,'800080'],[168,'ff0000'],[192,'ffffff']],whole,
    ]);
  await fragmentation('rowspan-stops-at-group',
    `<header></header><table class="keep"><tbody></tbody></table>
    <table style="border-collapse:collapse"><tbody></tbody><tbody class="keep">
      <tr><td rowspan="4" class="y"></td><td class="b"></td></tr><tr><td class="p"></td></tr>
    </tbody><tbody><tr><td class="b"></td></tr></tbody></table><footer class="p"></footer>`,[
      lead,[[0,'ffffff'],[48,'ffff00'],[176,'0000ff'],[240,'ffffff']],p64,
    ]);
  await fragmentation('oversized-kept-spacing',
    `<header style="height:96px"></header><table class="keep" style="border-spacing:4px">
      <tbody class="keep"><tr class="keep"><td class="b" style="height:240px"></td></tr></tbody>
    </table><footer class="p"></footer>`,[
      stripe('008000',144),[[0,'ffffff'],[52,'0000ff'],[240,'ffffff']],
      [[0,'ffffff'],[48,'0000ff'],[100,'ffffff'],[104,'800080'],[168,'ffffff']],
    ]);
  if (engine === 'goose') {
    const page = await browser.newPage();
    try {
      await page.setContent('<table class="keep" style="break-inside:avoid"><tr><td style="height:216px"></td></tr></table>');
      const session = await page.context().newCDPSession(page);
      const pdf = options => session.send('Page.printToPDF',options);
      await assert.rejects(pdf({paperHeight:0}),/invalid print dimensions/);
      await assert.rejects(pdf({paperHeight:1,marginTop:0.5,marginBottom:0.5}),/content area is empty/);
      assert((await pdf({})).data,'printing must recover after empty paper');
    } finally { await page.close(); }

    // WPT CSS2/pagination/float-page-break-inside-avoid-5..8-print-ref.html
    // put page-break-before:always on floats; Chromium ignores break-before
    // on floats (following CSS Break 3) and fails those four WPTs.
    const forcedFloat = `<!doctype html><style>
      @page {size:5in 3in; margin:0.5in;}
      body {margin:0; print-color-adjust:exact}
      div {height:96px; width:96px; background:green}
      aside {float:left; width:96px; height:96px; page-break-before:always; background:blue}
    </style><div></div><aside></aside>`;
    assert.deepEqual((await render('forced-float-break.html',forcedFloat)).map(s=>bands(s,100)[2]),[
      [[0,'ffffff'],[48,'008000'],[144,'ffffff']],
      [[0,'ffffff'],[48,'0000ff'],[144,'ffffff']],
    ],engine+' forced break-before on float');

    // Chromium's PDF raster bleeds a scanline into the upper margin.
    await fragmentation('negative-margin-after-forced-break',
      '<header></header><div class="b keep force" style="margin-top:-32px;height:96px"></div><footer class="p"></footer>',[
        [[0,'ffffff'],[48,'008000'],[168,'ffffff'],[208,'0000ff'],[240,'ffffff']],
        [[0,'ffffff'],[48,'0000ff'],[112,'800080'],[176,'ffffff']],
      ]);
  }
}

// Issue #519: negative auto page margins, cloned borders around overflowing
// monolithic children, and page-margin-safety with printer safePrintableInset.
async function pageGeometry(browser, engine) {
  const page = await browser.newPage();
  const cdpPrint = async (name, html, { safePrintableInset, repeat = false } = {}) => {
    await page.setContent(html);
    await page.evaluate(() => document.fonts.ready.then(() => true));
    const screen = repeat && await page.screenshot();
    const session = await page.context().newCDPSession(page);
    try {
      const params = {
        transferMode: 'ReturnAsBase64', printBackground: true, preferCSSPageSize: true,
        paperWidth: 5, paperHeight: 3,
        marginTop: 0.5, marginBottom: 0.5, marginLeft: 0.5, marginRight: 0.5,
      };
      if (safePrintableInset !== undefined) params.safePrintableInset = safePrintableInset;
      const render = async label => {
        const reply = await session.send('Page.printToPDF', params);
        assert(reply.data && !reply.stream, 'Expected inline PDF data for ' + label);
        await writeFile(join(out, label + '.pdf'), Buffer.from(reply.data, 'base64'));
        return raster(label);
      };
      const sheets = await render(name);
      if (repeat) {
        assert(screen.equals(await page.screenshot()), name + ' changed screen pixels');
        assertSamePages(sheets, await render(name + '-repeat'), name + ' repeated print');
      }
      return sheets;
    } finally { await session.detach(); }
  };
  try {
    // Negative auto page margins center an oversized page area on the sheet.
    const negTest = await cdpPrint(engine + '-neg-auto', `<!doctype html><style>
      @page { size: 300px; width: 340px; height: 340px; margin: auto; }
      :root { print-color-adjust: exact; }
      body { margin: 0; background: yellow; }
      .box { width: 300px; height: 300px; border: 20px solid red; background: green; }
    </style><div class="box">Green</div>`);
    const negRef = await cdpPrint(engine + '-neg-auto-ref', `<!doctype html><style>
      @page { size: 300px; margin: 0; }
      :root { print-color-adjust: exact; }
      body { margin: 0; background: green; }
    </style><div>Green</div>`);
    assert.equal(negTest.length, 1);
    assert.deepEqual(bands(negTest[0], 150).slice(0, 2), [300, 300]);
    assertSamePages(negRef, negTest, engine + ' negative auto page margins');

    // Explicit and computed negative margins clip the page border at the sheet.
    for (const margin of ['-20px', 'auto']) {
      const clipped = await cdpPrint(engine + '-clip-' + margin, `<!doctype html><style>
        @page { size: 300px; width: 300px; height: 300px; margin: ${margin};
                border: 20px solid red; background: yellow; }
        :root { print-color-adjust: exact; }
        body { margin: 0; background: green; }
      </style><div>Green</div>`);
      assertSamePages(negRef, clipped, engine + ' clipped page border ' + margin);
    }

    // box-decoration-break:clone around a tall monolithic child followed by more content.
    const monoTest = await cdpPrint(engine + '-mono-clone', `<!doctype html><style>
      @page { size: 400px 300px; margin: 0; }
      :root { print-color-adjust: exact; }
      body { margin: 0; }
    </style><div style="box-decoration-break:clone; height:1800px; border:solid black; border-width:10px 0; border-bottom-color:gray;">
      <div style="contain:size; width:50%; box-sizing:border-box; border:solid hotpink; height:850px; background:yellow;"></div>
      <div style="width:25%; height:300px; background:cyan;"></div>
    </div>`);
    const monoRef = await cdpPrint(engine + '-mono-clone-ref', `<!doctype html><style>
      @page { size: 400px 300px; margin: 0; }
      :root { print-color-adjust: exact; }
      body { margin: 0; }
      .b { border: solid black; border-width: 10px 0; border-bottom-color: gray; }
    </style>
    <div class="b"><div style="width:50%; box-sizing:border-box; border:solid hotpink; height:850px; background:yellow;"></div></div>
    <div class="b"><div style="width:25%; height:10px; background:cyan;"></div></div>
    <div class="b"><div style="width:25%; height:280px; background:cyan;"></div></div>
    <div class="b"><div style="width:25%; height:10px; background:cyan;"></div><div style="height:270px;"></div></div>
    <div class="b"><div style="height:280px;"></div></div>
    <div class="b"><div style="height:100px;"></div></div>`);
    assert.equal(monoTest.length, 7);
    // Chromium 159 fails monolithic-overflow-032-print.tentative.html on sheet 7
    // (closing border at y=130 instead of y=110) while matching sheets 1-6.
    if (engine === 'goose') {
      assertSamePages(monoRef, monoTest, engine + ' monolithic overflow clone');
    } else {
      assertSamePages(monoRef.slice(0, 6), monoTest.slice(0, 6), engine + ' monolithic overflow clone sheets 1-6');
    }
    // Sheet 3 must close Fragment 1 at y=260..270 and open Fragment 2 at y=270..300.
    assert.deepEqual(bands(monoTest[2], 50), [400, 300, [
      [0, 'ffff00'], [257, 'ff69b4'], [260, '808080'], [270, '000000'], [280, '00ffff'], [290, '808080'],
    ]]);

    // The continuation starts partway down a short left sheet. Its final
    // 110px must end before the sibling, even after a screen repaint.
    const mixed = await cdpPrint(engine + '-mono-mixed', `<!doctype html><style>
      @page { size: 400px 300px; margin: 0; }
      @page :left { size: 400px 240px; }
      :root { print-color-adjust: exact; }
      body { margin: 0; }
    </style><div style="box-decoration-break:clone; border:solid black; border-width:10px 0; border-bottom-color:gray">
      <div style="contain:size; height:850px; background:yellow"></div>
      <div style="height:300px; background:cyan"></div>
    </div><div style="height:10px; background:red"></div>`, { repeat: true });
    assert.equal(mixed.length, 5);
    assert.deepEqual(bands(mixed[3], 40), [400, 240, [
      [0, 'ffff00'], [20, '808080'], [30, '000000'], [40, '00ffff'], [230, '808080'],
    ]]);
    assert.deepEqual(bands(mixed[4], 40), [400, 300, [
      [0, '000000'], [10, '00ffff'], [120, '808080'], [130, 'ff0000'], [140, 'ffffff'],
    ]]);

    if (engine === 'goose') {
      // page-margin-safety: add & clamp with CDP safePrintableInset (cm).
      // A bare <meta name="safe-printable-inset"> without CDP safePrintableInset must not apply.
      const addHtml = `<!doctype html><meta name="safe-printable-inset" content="1.27"><style>
        @page { margin: 0; margin-top: 30px; margin-right: 30px; page-margin-safety: add; }
        :root { print-color-adjust: exact; }
        body { margin: 0; background: yellow; }
      </style>`;
      const unspoofed = await cdpPrint(engine + '-pms-unspoofed', addHtml);
      assert.deepEqual(bands(unspoofed[0], 10), [480, 288, [[0, 'ffffff'], [30, 'ffff00']]]);
      const added = await cdpPrint(engine + '-pms-add', addHtml, { safePrintableInset: 1.27 });
      assert.deepEqual(bands(added[0], 47), [480, 288, [[0, 'ffffff']]]);
      assert.deepEqual(bands(added[0], 48), [480, 288, [[0, 'ffffff'], [78, 'ffff00'], [240, 'ffffff']]]);
      assert.deepEqual(bands(added[0], 401), [480, 288, [[0, 'ffffff'], [78, 'ffff00'], [240, 'ffffff']]]);
      assert.deepEqual(bands(added[0], 402), [480, 288, [[0, 'ffffff']]]);

      const clamped = await cdpPrint(engine + '-pms-clamp', `<!doctype html><style>
        @page { margin: 0; margin-top: 70px; margin-right: 70px; page-margin-safety: clamp; }
        :root { print-color-adjust: exact; }
        body { margin: 0; background: yellow; }
      </style>`, { safePrintableInset: 1.27 });
      assert.deepEqual(bands(clamped[0], 48), [480, 288, [[0, 'ffffff'], [70, 'ffff00'], [240, 'ffffff']]]);
      assert.deepEqual(bands(clamped[0], 409), [480, 288, [[0, 'ffffff'], [70, 'ffff00'], [240, 'ffffff']]]);
      assert.deepEqual(bands(clamped[0], 410), [480, 288, [[0, 'ffffff']]]);

      // Margin-box page-margin-safety (non-inherited, outer-edge only, auto-margin shift).
      const pmsBoxes = await cdpPrint(engine + '-pms-boxes',
        await readFile(join(root, 'css/css-page/tentative/safe-printable-inset-003-print.html'), 'utf8'),
        { safePrintableInset: 0.635 });
      const pmsBoxesRef = await cdpPrint(engine + '-pms-boxes-ref',
        await readFile(join(root, 'css/css-page/tentative/safe-printable-inset-003-print-ref.html'), 'utf8'),
        { safePrintableInset: 0.635 });
      assert.equal(pmsBoxes.length, 1);
      assertSamePages(pmsBoxesRef, pmsBoxes, engine + ' page-margin-safety margin boxes');

      // Huge safePrintableInset falls back gracefully without error or hang.
      const large = await cdpPrint(engine + '-pms-large', `<!doctype html><style>
        @page { page-margin-safety: clamp; margin: 0; }
        :root { print-color-adjust: exact; }
        body { margin: 0; }
      </style><div style="height:400px; background:green;"></div>`, { safePrintableInset: 100 });
      assert.equal(large.length, 3);
      assert.deepEqual(bands(large[0], 100), [480, 288, [[0, 'ffffff'], [48, '008000'], [240, 'ffffff']]]);
    }
    console.log(engine, 'page geometry, monolithic clone, and page-margin-safety passed');
  } finally { await page.close(); }
}

// Issue #520: <details> forced page breaks, iframe[srcdoc] relative image URLs,
// and print-only <object> PNG/SVG loading with #95 / negative controls.
async function detailsAndEmbedded(browser, engine) {
  const crc32 = bytes => {
    let c = 0xffffffff;
    for (const b of bytes) {
      c ^= b;
      for (let i = 0; i < 8; i++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const buf = Buffer.alloc(12 + data.length);
    buf.writeUInt32BE(data.length, 0);
    body.copy(buf, 4);
    buf.writeUInt32BE(crc32(body), 8 + data.length);
    return buf;
  };
  const solidPng = (w, h, r, g, b) => {
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(w, 0);
    ihdr.writeUInt32BE(h, 4);
    ihdr[8] = 8;
    ihdr[9] = 2;
    const row = Buffer.alloc(1 + w * 3);
    for (let x = 0; x < w; x++) { row[1 + x * 3] = r; row[2 + x * 3] = g; row[3 + x * 3] = b; }
    return Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      chunk('IHDR', ihdr),
      chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: h }, () => row)))),
      chunk('IEND', Buffer.alloc(0)),
    ]);
  };
  const greenBox = (ppm, tol = 0) => {
    const header = /^P6\s+(\d+)\s+(\d+)\s+255\n/.exec(ppm.toString('ascii', 0, 64));
    assert(header, 'expected P6 PPM');
    const w = Number(header[1]), h = Number(header[2]), off = header[0].length;
    let minX = w, maxX = -1, minY = h, maxY = -1, count = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const at = off + (y * w + x) * 3;
        if (ppm[at] <= tol && ppm[at + 1] >= 255 - tol && ppm[at + 2] <= tol) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
          count++;
        }
      }
    }
    return { minX, maxX, minY, maxY, count };
  };
  const greenPng = solidPng(100, 50, 0, 255, 0);
  const greenSvg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="50"><rect fill="lime" width="100" height="50"/></svg>\n');
  const routes = new Map([
    ['/images/green-100x50.png', { body: greenPng, headers: { 'Content-Type': 'image/png' } }],
    ['/images/green-100x50.svg', { body: greenSvg, headers: { 'Content-Type': 'image/svg+xml' } }],
    ['/images/never-hidden.png', { body: greenPng, headers: { 'Content-Type': 'image/png' } }],
    ['/images/never-closed.png', { body: greenPng, headers: { 'Content-Type': 'image/png' } }],
    ['/images/blocked-csp.png', { body: greenPng, headers: { 'Content-Type': 'image/png' } }],
    ['/images/blocked-csp.svg', { body: greenSvg, headers: { 'Content-Type': 'image/svg+xml' } }],
  ]);
  const requests = [];
  const server = createServer((req, res) => {
    const path = req.url.split('?', 1)[0];
    requests.push(path);
    const entry = routes.get(path);
    if (!entry) return res.writeHead(404).end();
    res.writeHead(200, entry.headers).end(entry.body);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const opts = {
    width: '5in', height: '3in', printBackground: true, preferCSSPageSize: true,
    margin: { top: '0.5in', right: '0.5in', bottom: '0.5in', left: '0.5in' },
  };
  const run = async (name, path, html, headers = {}, checkScreen = false) => {
    routes.set(path, { body: html, headers: { 'Content-Type': 'text/html; charset=utf-8', ...headers } });
    const page = await browser.newPage();
    try {
      await page.goto(origin + path);
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
      const screenBefore = checkScreen ? await page.screenshot() : null;
      const before = requests.slice();
      const label = engine + '-520-' + name;
      await page.pdf({ ...opts, path: join(out, label + '.pdf') });
      const sheets = await raster(label);
      const text = execFileSync('pdftotext', ['-layout', join(out, label + '.pdf'), '-'], { encoding: 'utf8' });
      const screenAfter = checkScreen ? await page.screenshot() : null;
      return { sheets, text, before, after: requests.slice(), screenBefore, screenAfter };
    } finally { await page.close(); }
  };
  try {
    // 1. <details> forced page breaks (top-level and inside a table cell).
    const dRef = await run('details-ref', '/d-ref.html', `<!doctype html>
      <body><div><div style="page-break-after: always;">Summary</div><p>Details body.</p></div></body>`);
    const dAfter = await run('details-after', '/d-after.html', `<!doctype html>
      <style>summary { list-style-type: none; }</style>
      <body><details open><summary style="page-break-after: always;">Summary</summary><p>Details body.</p></details></body>`);
    const dBefore = await run('details-before', '/d-before.html', `<!doctype html>
      <style>summary { list-style-type: none; }</style>
      <body><details open><summary>Summary</summary><p style="page-break-before: always;">Details body.</p></details></body>`);
    assert.equal(dRef.sheets.length, 2);
    assertSamePages(dRef.sheets, dAfter.sheets, engine + ' details page-break-after');
    assertSamePages(dRef.sheets, dBefore.sheets, engine + ' details page-break-before');

    const cellRef = await run('cell-details-ref', '/cd-ref.html', `<!doctype html>
      <style>table { border-spacing: 0; } td { padding: 0; }</style>
      <body><table><tr><td><div style="page-break-after: always;">Cell Head</div><p>Cell Body</p></td></tr></table></body>`);
    const cellTest = await run('cell-details', '/cd-test.html', `<!doctype html>
      <style>table { border-spacing: 0; } td { padding: 0; } summary { list-style-type: none; }</style>
      <body><table><tr><td><details open><summary style="page-break-after: always;">Cell Head</summary><p>Cell Body</p></details></td></tr></table></body>`);
    assert.equal(cellTest.sheets.length, 2);
    assertSamePages(cellRef.sheets, cellTest.sheets, engine + ' table cell details forced break');

    // 2. iframe[srcdoc] root-relative and directory-relative image URLs.
    const sRef = await run('srcdoc-ref', '/images/s-ref.html', `<!doctype html>
      <style>body { margin: 0 } img { margin: 16px; }</style>
      <img src="/images/green-100x50.png">`);
    if (engine === 'goose') assert.deepEqual(greenBox(sRef.sheets[0]), { minX: 64, maxX: 163, minY: 64, maxY: 113, count: 5000 });
    else assert(greenBox(sRef.sheets[0], 4).count >= 5000);
    const sRoot = await run('srcdoc-root', '/s-root.html', `<!doctype html>
      <iframe frameborder=0 srcdoc="<img src=/images/green-100x50.png>"></iframe>`);
    const sRel = await run('srcdoc-rel', '/images/s-rel.html', `<!doctype html>
      <iframe frameborder=0 srcdoc="<img src=green-100x50.png>"></iframe>`);
    assertSamePages(sRef.sheets, sRoot.sheets, engine + ' srcdoc root-relative image');
    assertSamePages(sRef.sheets, sRel.sheets, engine + ' srcdoc directory-relative image');

    // 3. Print-only <object> PNG & SVG with screen-pixel preservation and negative controls.
    const oRef = await run('obj-ref', '/o-ref.html', `<!doctype html>
      <p>Print only object.</p><img src="/images/green-100x50.png">`);
    if (engine === 'goose') assert.equal(greenBox(oRef.sheets[0]).count, 5000);
    else assert(greenBox(oRef.sheets[0], 4).count >= 5000);

    for (const [kind, path, mime] of [
      ['png', '/images/green-100x50.png', 'image/png'],
      ['svg', '/images/green-100x50.svg', 'image/svg+xml'],
    ]) {
      requests.length = 0;
      const res = await run('obj-' + kind, '/o-' + kind + '.html', `<!doctype html>
        <style>@media not print { .print-only { display: none; } }</style>
        <p>Print only object.</p>
        <div><object class="print-only" data="${path}" type="${mime}"></object></div>`, {}, true);
      assert(!res.before.includes(path), `${engine} print-only ${kind} fetched on screen`);
      assert(res.after.includes(path), `${engine} print-only ${kind} fetched on print`);
      assert(res.screenBefore.equals(res.screenAfter), `${engine} print-only ${kind} changed screen pixels`);
      // Chromium 159 fails object-svg-only-for-print (crbug.com/41477900): it
      // prints an empty 300x150 box that overflows onto a blank second sheet.
      if (engine === 'goose' || kind !== 'svg') {
        assertSamePages(oRef.sheets, res.sheets, `${engine} print-only object ${kind}`);
      }
    }

    requests.length = 0;
    const negHidden = await run('neg-hidden', '/neg-hidden.html', `<!doctype html>
      <style>@media not print { .print-only { display: none; } } #always { display: none; }</style>
      <p>Hidden objects.</p>
      <object id="always" data="/images/never-hidden.png" type="image/png"></object>
      <details><summary>Closed</summary><object class="print-only" data="/images/never-closed.png" type="image/png"></object></details>`);
    assert(!negHidden.after.includes('/images/never-hidden.png'), engine + ' display:none object fetched on print');
    assert(!negHidden.after.includes('/images/never-closed.png'), engine + ' closed details object fetched on print');
    assert.equal(greenBox(negHidden.sheets[0]).count, 0);

    requests.length = 0;
    const negCsp = await run('neg-csp', '/neg-csp.html', `<!doctype html>
      <style>@media not print { .print-only { display: none; } }</style>
      <object class="print-only" data="/images/blocked-csp.png" type="image/png">Fallback PNG</object>
      <object class="print-only" data="/images/blocked-csp.svg" type="image/svg+xml">Fallback SVG</object>`,
      { 'Content-Security-Policy': "object-src 'none'" });
    assert(!negCsp.after.includes('/images/blocked-csp.png'), engine + ' CSP object-src none leaked PNG');
    assert(!negCsp.after.includes('/images/blocked-csp.svg'), engine + ' CSP object-src none leaked SVG');
    assert.equal(greenBox(negCsp.sheets[0]).count, 0);
    assert(negCsp.text.includes('Fallback PNG') && negCsp.text.includes('Fallback SVG'), engine + ' CSP fallback text missing');

    console.log(engine, 'details fragmentation, srcdoc images, and print-only objects passed');
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

async function check(browser, engine) {
  let counts = 0, exact = 0, positives = 0, different = 0;
  try {
    if (engine === 'chromium') assert.equal(browser.version(), '159.0.8154.6');
    await fixedMargins(browser,engine);
    await generatedMargins(browser,engine);
    await pageGeometry(browser,engine);
    await detailsAndEmbedded(browser,engine);
    await nestedKeeps(browser,engine);
    await pagedColumns(browser,engine);
    for (const [key,source] of Object.entries(fragments)) {
      const sheets = await print(browser, engine, key, engine+'-'+key, source);
      checkFragments(engine, key, sheets);
    }
    await artwork(browser, engine);
    for (const path of cases) {
      const file = join(root, path);
      const html = await readFile(file, 'utf8');
      const links = [...html.matchAll(/<link rel="(match|mismatch)" href="([^"]+)"/g)];
      if (links.length !== 1) throw Error('Expected one reference for ' + file);
      const name = engine + '-' + basename(file, '.html');
      const test = await print(browser, engine, file, name + '-test');
      const [, relation, href] = links[0];
      const reference = join(href.startsWith('/') ? root : dirname(file), href);
      const ref = await print(browser, engine, reference, name + '-ref');
      const changes = [];
      for (let i = 0; i < Math.max(test.length, ref.length); i++)
        if (!test[i] || !ref[i] || !test[i].equals(ref[i])) changes.push(i + 1);
      // A mismatch reference can differ only in page count, as when a
      // frameset overflows onto an otherwise blank second sheet.
      if (relation === 'mismatch') {
        if (changes.length) different++;
        console.log(name, test.length + '/' + ref.length, changes.length ? 'different as expected' : 'unexpected match');
        continue;
      }
      assert(paper.includes(path), 'Unknown print pair '+path);
      const count = expectedPages.get(path);
      assert.equal(test.length,count,name+' fixture page count');
      assert.equal(ref.length,count,name+' reference page count');
      checkPrintedCase(engine, path, test);
      positives++;
      if (test.length === ref.length) counts++;
      if (!changes.length) exact++;
      console.log(name, test.length + '/' + ref.length, changes.length ? 'different pages ' + changes.join(',') : 'exact');
    }
    if (positives !== 15) throw Error('Expected 15 match references and one mismatch');
    if (engine === 'goose' && exact + different !== cases.length) process.exitCode = 1;
    console.log(engine, counts + '/' + positives, 'page counts match,', exact + '/' + positives, 'exact,',
      different + '/' + (cases.length - positives), 'expected differences');
  } finally { await browser.close(); }
}

const command = process.argv.includes('--node') ? [process.execPath, 'host/ks-serve.mjs'] : [process.env.KS_HOST || 'out/ks-serve'];
const host = spawn(command[0], [...command.slice(1),'--port','0'], { stdio: ['ignore', 'pipe', 'inherit'] });
try {
  const lines = createInterface({ input: host.stdout });
  const first = await lines[Symbol.asyncIterator]().next();
  const endpoint = first.value?.match(/ws:\/\/\S+/)?.[0];
  if (!endpoint) throw Error('No browser endpoint from host');
  await check(await chromium.connectOverCDP(endpoint), 'goose');
} finally { host.kill(); }
if (process.env.CHROMIUM) {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM, chromiumSandbox:true });
  await check(browser,'chromium');
}
