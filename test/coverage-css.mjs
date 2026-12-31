// CSS rule usage, which page.coverage reads: every answer below is Chromium's.
//   KS_HOST=out/ks-serve node test/coverage-css.mjs     (without KS_HOST: the Node host)
//   CHROMIUM=/path/to/chromium node test/coverage-css.mjs     (checks the test itself)
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
const { chromium } = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');

const style = text => `<style>${text}</style>`;
const files = {
  '/main.css': '@import "part.css";\n.a{color:red}\n.no{color:blue}',
  '/part.css': '/* ü */ .b{color:red}\r\n@media all{.no{top:0}}\r\n.c{color:red}',
  '/print.css': '.b{top:0}', '/layer.css': '.c{top:0}\n.no{top:0}',
};
// name: [page, what is used of each of its sheets, what a script does first]
const cases = {
  'simple rules': [style('p{color:red}.u{color:blue}\n  p , i /*x*/ {\n color : red ;\n}\n/*c*/ b{}i{;}') + '<p>x<b>b', [['p{color:red}', 'p , i /*x*/ {\n color : red ;\n}', 'b{}']]],
  'offsets are UTF-16': [style('/* é😀 */p/*a*/{/*b*/color:red/*c*/}/*d*/.é::before{content:"😀"}') + '<p class=é>x', [['p/*a*/{/*b*/color:red/*c*/}', '.é::before{content:"😀"}']]],
  'broken rules': [style('p{color:red}}} i{top:0} p{top:0}\np{foo:bar}\n!!{top:0}\np{top:0') + '<p>x<i>i', [['p{color:red}', 'p{top:0}', 'p{foo:bar}', 'p{top:0']]],
  'conditional groups': [style('@media all{p{color:red}}@media print{p{color:blue}}@media all{.no{top:0}}@supports (color:red){p{top:0}}@supports (foo:bar){p{top:1px}}@supports not (foo:bar){@media all{p{left:0}}}'),
    [['all{', 'p{color:red}', '(color:red){', 'p{top:0}', 'not (foo:bar){', 'all{', 'p{left:0}']], () => document.body.append(document.createElement('p'))],
  'layers, scopes, containers': [style('div{container-type:inline-size;width:100px}@layer a{p{left:0}.z{left:0}}@layer q;@layer  {p{top:0}}@scope(body) to (.k){p{bottom:0}}@scope(.no){p{top:0}}@container (min-width:50px){p{right:0}}@container (min-width:500px){p{left:0}}') + '<div><p>x</div>',
    [['div{container-type:inline-size;width:100px}', 'a{p{left:0}.z{left:0}}', 'p{left:0}', '{p{top:0}}', 'p{top:0}', '(body) to (.k){', 'p{bottom:0}', '(min-width:50px){', 'p{right:0}']]],
  'starting style': [style('@starting-style{p{opacity:0}}') + '<p>x', [['{', 'p{opacity:0}']]],
  'nested rules': [style('div{color:red;p{top:0}&.n{top:1px}margin:0;@media all{left:0;i{top:0}bottom:0}.zz{top:0}right:0}\nul{li{color:red}}\nol{li{color:red}}\n.none{color:red;@media all{top:0}}') + '<div><p>x<i>x</i></div><ul><li>q</ul><ol></ol>',
    [['div{color:red;', 'p{top:0}', 'margin:0;', 'all{', 'left:0;', 'i{top:0}', 'bottom:0', 'right:0', 'ul{', 'li{color:red}', 'ol{']]],
  'nested rules with space': [style('div {\n  color:red;\n\n  /*x*/ p { top:0 }\n\n  margin:0; /*y*/\n\n  @media all {\n    left:0;\n\n    i { top:0 }\n  }\n  right:0\n}\nul {\n\n  li { color:red }\n}') + '<div><p>x<i>x</i></div><ul><li>q</ul>',
    [['div {\n  color:red;', 'p { top:0 }', 'margin:0;', 'all ', 'left:0;', 'i { top:0 }', 'right:0\n', 'ul ', 'li { color:red }']]],
  'pseudo-elements': [style('p::before{content:"a"}p::after{color:red}p::first-line{color:red}p::selection{color:red}input::placeholder{color:red}li::marker{color:red}p::first-letter{color:red}p:hover{color:blue}div::backdrop{color:red}p::highlight(x){color:red}') + '<p>x</p><input placeholder=a><li>a<div></div>',
    [['p::before{content:"a"}', 'p::first-line{color:red}', 'p::selection{color:red}', 'input::placeholder{color:red}', 'li::marker{color:red}', 'p::first-letter{color:red}', 'p::highlight(x){color:red}']]],
  'only style rules': [style('@keyframes k{from{top:0}to{top:1px}}@font-face{font-family:x;src:url(x)}@page{margin:0}@property --x{syntax:"*";inherits:false}p{animation:k 1s}') + '<p>x', [['p{animation:k 1s}']]],
  'what is not shown': [style('.h{display:none}.h i,.h::before{color:red;content:"x"}.o i{top:0}') + '<div class=h><i>x</i></div>', [['.h{display:none}']]],
  'shown later': [style('.h{display:none}.h i{color:red}.o i{top:0}') + '<div class=h><i>x</i></div>', [['.h{display:none}', '.o i{top:0}']], () => { document.querySelector('.h').className = 'o'; }],
  'nothing shown, then shown': [style('.x i{color:red}') + '<div class=x style="display:none"><i>x</i></div>', [['.x i{color:red}']], () => { document.body.offsetTop; document.querySelector('.x').style.display = ''; }],
  'elements that are gone': [style('.a{color:red}.b{color:red}.c{color:red}') + '<p>x', [['.a{color:red}', '.b{color:red}']], () => {
    const p = document.querySelector('p');
    p.className = 'a'; p.offsetTop; p.className = 'b'; getComputedStyle(p).color; p.className = 'c'; p.className = ''; p.remove();
  }],
  'questions of a script': [style('i{color:red}') + '<p>x', [[]], () => { document.querySelector('i'); document.createElement('i').matches('i'); }],
  'inserted rules': [style('.a  {color:red}.u{color:blue}p{top:0}') + '<p class=a>x', [['.a  {color:red}', 'p{top:0}']], () => {
    const [s] = document.styleSheets, p = document.querySelector('p');
    p.offsetTop; p.className = ''; p.offsetTop; s.insertRule('body{color:red}', 0); s.deleteRule(2); p.offsetTop;
  }],
  'changed and deleted rules': [style('.a{color:red}.b{color:red}p{color:red}') + '<p class="a b">x', [['p{color:red}']], () => {
    const [s] = document.styleSheets;
    document.body.offsetTop; s.cssRules[0].style.color = 'green'; s.deleteRule(1); document.body.offsetTop;
  }],
  'new text': [style('.a{color:red}.u{color:blue}') + '<p class=a>x', [['.a{color:red}', 'p{top:0}']], () => { document.body.offsetTop; document.querySelector('style').append('p{top:0}.k{top:0}'); }],
  'a sheet that is gone': [style('.a{color:red}') + '<p class=a>x', [], () => { document.body.offsetTop; document.querySelector('style').remove(); }],
  'a sheet of inserted rules': ['<p>x', [['p { top: 0px; }']], () => {
    const e = document.createElement('style');
    document.head.append(e); e.sheet.insertRule('p{top:0}'); document.body.offsetTop; e.sheet.insertRule('i{top:0}');
  }],
  'adopted sheets': ['<p class=a>x', [['p{top:0}'], ['.a { top: 0px; }', 'body { top: 0px; }'], []], () => {
    const [s, t, u] = [new CSSStyleSheet, new CSSStyleSheet, new CSSStyleSheet({ media: 'print' })], p = document.querySelector('p');
    s.replaceSync('p{top:0}  .k{top:0}'); t.replaceSync('.k{top:0}  .a{top:0}'); u.replaceSync('p{left:0}');
    document.adoptedStyleSheets = [s, t, u]; p.offsetTop; p.className = ''; p.offsetTop;
    t.insertRule('body{top:0}', 2); p.offsetTop;
  }],
  'shadow trees': ['<div id=h></div><p>x', [[':host{top:0}', 'p{top:0}', '::slotted(b){top:0}']], () => {
    const h = document.querySelector('#h');
    h.attachShadow({ mode: 'open' }).innerHTML = '<style>:host{top:0}p{top:0}i{top:0}::slotted(b){top:0}</style><p>x</p><slot></slot>';
    h.append(document.createElement('b'));
  }],
  'linked and imported sheets': ['<link rel=stylesheet href=/main.css><b class="a b">x</b>', [['.a{color:red}'], ['.b{color:red}']]],
  'conditions of an import': [style('@import "print.css" print;@import "layer.css" layer(x) screen;.b{top:0}') + '<b class="b c">x</b>', [['.b{top:0}'], ['.c{top:0}'], []]],
  'frames': [style('p{color:red}') + '<iframe srcdoc="<style>p{top:0}i{top:0}</style><p>x"></iframe><iframe src="/frame"></iframe><iframe style="display:none" srcdoc="<style>p{right:0}</style><p>x"></iframe>', [[], ['p{top:0}'], ['p{left:0}'], []]],
  'the media of a sheet': ['<style media=print>p{color:red}</style><style media=screen>p{top:0}</style><p>x', [[], ['p{top:0}']]],
};

const site = createServer((q, r) => {
  const text = files[q.url], name = decodeURIComponent(q.url.slice(1));
  r.setHeader('content-type', text === undefined ? 'text/html;charset=utf-8' : 'text/css;charset=utf-8');
  r.end(text ?? (q.url === '/frame' ? style('p{left:0}b{left:0}') + '<p>x' : `<!doctype html><title>t</title>${cases[name]?.[0] ?? ''}`));
});
await new Promise(y => site.listen(0, '127.0.0.1', y));
const at = `http://127.0.0.1:${site.address().port}/`;
let browser, host, failed = 0;
if (process.env.CHROMIUM) browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
else {
  const native = process.env.KS_HOST, dir = native && resolve(native, '..');
  host = spawn(native ? resolve(native) : process.execPath, [...(native ? ['--engine', join(dir, 'ks-engine'), '--assets', join(dir, 'assets')] : ['host/ks-serve.mjs']), '--port', '0'], { stdio: ['ignore', 'pipe', 'ignore'] });
  let said = '';
  browser = await chromium.connectOverCDP(await new Promise(y => host.stdout.on('data', x => { const m = /ws:\/\/\S+(?=\s)/.exec(said += x); if (m) y(m[0]); })));
}
const context = await browser.newContext();
const check = async (name, run) => {
  try { await run(); console.log('ok   ' + name); } catch (e) { failed++; console.log(`FAIL ${name}\n${e.stack}`); }
};
// Chromium notes what is used as it draws a frame.
const drawn = page => page.evaluate(() => new Promise(y => requestAnimationFrame(() => setTimeout(() => y(document.body.offsetTop), 60))));
// A session that knows the sheets of its page, and says what is used of each.
const watch = async page => {
  const s = await context.newCDPSession(page), sheets = new Map();
  s.on('CSS.styleSheetAdded', ({ header: h }) => sheets.set(h.styleSheetId, h));
  s.on('CSS.styleSheetRemoved', e => sheets.delete(e.styleSheetId));
  await s.send('DOM.enable'); await s.send('CSS.enable');
  const read = async rules => {
    const out = [];
    for (const id of sheets.keys()) {
      const text = (await s.send('CSS.getStyleSheetText', { styleSheetId: id }).catch(() => {}))?.text;
      if (text === undefined) { sheets.delete(id); continue; } // of an earlier document
      const own = rules.filter(r => r.styleSheetId === id).sort((a, b) => a.startOffset - b.startOffset || a.endOffset - b.endOffset);
      assert(own.every(r => r.used));
      out.push(own.map(r => text.slice(r.startOffset, r.endOffset)));
    }
    return out;
  };
  return { s, sheets, read, start: () => s.send('CSS.startRuleUsageTracking'), take: async () => read((await s.send('CSS.takeCoverageDelta')).coverage), stop: async () => read((await s.send('CSS.stopRuleUsageTracking')).ruleUsage) };
};
const sorted = list => list.map(x => JSON.stringify(x)).sort(); // sheets are told of in any order

const page = await context.newPage(), all = await watch(page);
for (const [name, [, expected, act]] of Object.entries(cases)) await check(name, async () => {
  await page.goto('about:blank');
  await all.start();
  await page.goto(at + encodeURIComponent(name));
  if (act) await page.evaluate(act);
  await drawn(page);
  assert.deepEqual(sorted(await all.stop()), sorted(expected));
});

// Each has a page of its own: Chromium keeps some state after a stop.
const alone = (name, run) => check(name, async () => {
  const page = await context.newPage();
  try { await page.goto(at); await run(page, await watch(page)); } finally { await page.close(); }
});
await alone('what was there before the start counts, and what was used before does not', async (page, all) => {
  await page.setContent(style('.a{top:0}.b{top:0}.c{top:0}') + '<p class=a>x');
  await drawn(page);
  await page.evaluate(() => { document.querySelector('p').className = 'b'; });
  await drawn(page);
  await all.start();
  await drawn(page);
  assert.deepEqual(await all.stop(), [['.b{top:0}']]);
});
// In Chromium the last to start gets all that follows.
if (!process.env.CHROMIUM) await alone('takeCoverageDelta tells of a rule once, and each session has its own', async (page, all) => {
  await page.setContent(style('.a{top:0}.b{top:0}.c{top:0}') + '<p class=a>x');
  const other = await watch(page), use = async name => { await page.evaluate(n => { document.querySelector('p').className = n; }, name); await drawn(page); };
  await all.start(); await drawn(page);
  assert.deepEqual(await all.take(), [['.a{top:0}']]);
  assert.deepEqual(await all.take(), [[]]);
  await use('b');
  await other.start(); await drawn(page);
  await use('c');
  assert.deepEqual(await all.stop(), [['.b{top:0}', '.c{top:0}']]);
  await use('a');
  assert.deepEqual(await other.stop(), [['.a{top:0}', '.b{top:0}', '.c{top:0}']]);
});
await alone('takeCoverageDelta leaves out what it told', async (page, all) => {
  await page.setContent(style('.a{top:0}.b{top:0}') + '<p class=a>x');
  await all.start(); await drawn(page);
  assert.deepEqual(await all.take(), [['.a{top:0}']]);
  await page.evaluate(() => { document.querySelector('p').className = 'b'; }); await drawn(page);
  assert.deepEqual(await all.take(), [['.b{top:0}']]);
  assert.deepEqual(await all.stop(), [[]]);
});
await alone('who does not track, or no longer, is told so', async (page, all) => {
  const off = /rule usage tracking is not enabled/;
  await assert.rejects(all.take(), off);
  await assert.rejects(all.stop(), off);
  await all.start();
  await all.s.send('CSS.disable');
  await assert.rejects(all.take(), off);
  await all.s.send('CSS.enable');
});
await alone('a new document starts anew', async (page, all) => {
  await all.start();
  await page.goto(at + 'simple%20rules'); await drawn(page);
  await page.goto(at + 'starting%20style'); await drawn(page);
  assert.deepEqual(await all.stop(), [['{', 'p{opacity:0}']]);
});
await check('page.coverage', async () => {
  const p = await context.newPage(), used = c => c.map(({ url, text, ranges }) => [url.slice(at.length), ranges.map(r => text.slice(r.start, r.end))]).sort();
  await p.coverage.startCSSCoverage();
  await p.goto(at + encodeURIComponent('linked and imported sheets'));
  await drawn(p);
  assert.deepEqual(used(await p.coverage.stopCSSCoverage()), [['main.css', ['.a{color:red}']], ['part.css', ['.b{color:red}']]]);
  // The old document's sheets don't turn up among those of the new one.
  for (let i = 0; i < 10; i++) {
    await p.goto(at + encodeURIComponent('simple rules'));
    await p.coverage.startCSSCoverage();
    await p.reload();
    if (process.env.CHROMIUM) await drawn(p);
    const got = await p.coverage.stopCSSCoverage();
    assert.deepEqual(got.map(({ text, ranges }) => ranges.map(r => text.slice(r.start, r.end))), cases['simple rules'][1]);
  }
  await p.coverage.startCSSCoverage({ resetOnNavigation: false }); await drawn(p);
  await p.goto(at + encodeURIComponent('simple rules')); await drawn(p);
  await p.goto(at + encodeURIComponent('starting style')); await drawn(p);
  assert.equal((await p.coverage.stopCSSCoverage()).length, 3);
  await p.close();
});

await browser.close().catch(() => {});
host?.kill();
site.closeAllConnections();
site.close();
console.log(failed ? `${failed} failed` : 'all passed');
process.exitCode = failed ? 1 : 0;
