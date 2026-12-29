// Pictures and time, measured from the client. Every page is made here.
// node tools/perf/findings/capture/repro.mjs CASE[:SIZE] ... [--chromium] [--runs 7]
// Without a case it lists them. KS_OUT is another build's `out` folder.
import { spawn } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = resolve(fileURLToPath(import.meta.url), '../../../../..');
const { values: opt, positionals } = parseArgs({ allowPositionals: true, options: {
  chromium: { type: 'boolean', default: false }, runs: { type: 'string', default: '7' } } });
const runs = Number(opt.runs);
const median = list => [...list].sort((a, b) => a - b)[list.length >> 1];
const wait = ms => new Promise(done => setTimeout(done, ms));
const page = (css, body) => `<!doctype html><meta charset="utf-8"><style>body{margin:0;font:14px Arial}${css}</style><body>${body}`;
const words = 'The quick brown fox jumps over the lazy dog while the page around it grows longer. ';
// About H pixels of text, with a list in it or the same lines without.
const long = (H, list = true) => page('main{width:900px;margin:auto}ul{padding-left:24px;margin:0}div{padding-left:24px}h2{margin:0;height:40px}pre{background:#f2f4f7;margin:0;height:64px}',
  `<main>${Array.from({ length: Math.ceil(H / 200) }, (_, i) => `<h2>Part ${i}</h2><pre>const value${i} = make(${i * 7919 % 10007});\nshow(value${i});</pre>
  ${list ? '<ul>' : ''}${`<${list ? 'li' : 'div'}>${words}${i * 7919 % 10007}</${list ? 'li' : 'div'}>`.repeat(6)}${list ? '</ul>' : ''}`).join('')}</main>`);
// An app of N elements, with ten rules for each kind of them, as a component library has.
const app = N => page(Array.from({ length: 2000 }, (_, i) => `:where(.k${i % 200}).k${i % 200} .part-${i % 10},.k${i % 200}:hover>.part-${i % 10}{padding:${i % 5}px;color:#${100 + i % 800}}`).join('') +
  'li:last-child{margin:0}.t{height:20px}', `<div id=app>${Array.from({ length: N / 4 }, (_, i) => `<div class="t k${i % 200}"><span class="part-${i % 10}">Name ${i}</span> <b class="part-${(i + 1) % 10}">value</b> <i>more</i></div>`).join('')}</div>`);

const shots = async (tab, options = {}, count = runs) => {
  const cdp = await tab.context().newCDPSession(tab), times = [];
  await cdp.send('Page.captureScreenshot', options);
  for (let i = 0; i < count; i++) {
    const start = performance.now();
    await cdp.send('Page.captureScreenshot', options);
    times.push(performance.now() - start);
  }
  return median(times);
};
const whole = (H, scale, list, extra) => async open => {
  const tab = await open(long(H, list), { deviceScaleFactor: scale });
  const ms = await shots(tab, { ...extra, captureBeyondViewport: true, clip: { x: 0, y: 0, width: 1280, height: H, scale: 1 } });
  return [ms, `peak memory of the largest process ${peak()} MB`];
};
const client = (html, act) => async open => {
  const tab = await open(html), times = [];
  await act(tab);
  for (let i = 0; i < runs; i++) { const start = performance.now(); await act(tab); times.push(performance.now() - start); }
  return [median(times)];
};
const inPage = (html, code) => async open => [await (await open(html)).evaluate(code)];
const each = code => `(() => { const all = []; for (let i = 0; i < 9; i++) { document.body.offsetHeight; const start = performance.now(); ${code}; all.push(performance.now() - start); }
  return all.sort((a, b) => a - b)[4]; })()`;
const overlay = 'const d = document.createElement("x-pane"); d.style.cssText = "position:fixed;inset:0;pointer-events:none"; ';

const cases = {
  transitions: [60, 'CSS transitions that run although nothing changed, N buttons, style sheet in a file', n => async open => {
    const tab = await open('/buttons?' + n);
    const count = await tab.evaluate(() => document.getAnimations().length), seen = [];
    for (let i = 0; i < 15; i++) seen.push((await tab.screenshot()).toString('base64'));
    return [count, `${seen.findIndex(s => s === seen.at(-1))} of the first pictures differ from the final one`];
  }],
  long: [44000, 'ms a PNG of a page N px high with lists', n => whole(n, 1, true)],
  long2: [30000, 'the same at scale factor 2', n => whole(n, 2, true)],
  nolist: [44000, 'ms a PNG of the same text without list items', n => whole(n, 1, false)],
  mask: [1000, 'ms page.screenshot with a mask on one element, app of N elements', n => client(app(n), tab => tab.screenshot({ mask: [tab.locator('.t').first()] }))],
  nomask: [1000, 'the same without a mask', n => client(app(n), tab => tab.screenshot())],
  style: [1000, 'ms page.screenshot with the option style: one rule that fits nothing', n => client(app(n), tab => tab.screenshot({ style: '.none{color:red}' }))],
  html: [1000, 'ms to add an empty overlay to <html>, lay out and remove it, N elements', n => inPage(app(n), each(overlay + 'document.documentElement.append(d); d.offsetWidth; d.remove()'))],
  body: [1000, 'the same, added to <body>', n => inPage(app(n), each(overlay + 'document.body.append(d); d.offsetWidth; d.remove()'))],
  same: [1280, 'ms a PNG of a page that did not change, viewport N wide', n => async open => [await shots(await open(app(1000), { viewport: { width: n, height: n * 5 / 8 } }))]],
  transparent: [1280, 'the same page with a transparent background', n => async open => {
    const tab = await open(app(1000), { viewport: { width: n, height: n * 5 / 8 } });
    await (await tab.context().newCDPSession(tab)).send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
    return [await shots(tab)];
  }],
  smooth: [16, 'px a page with scroll-behavior: smooth has moved after scrollBy(0, 20) every N ms for 1.5 s', n => inPage(page('html{scroll-behavior:smooth}body{height:20000px}', ''),
    `new Promise(done => { const start = performance.now(); (function step() { scrollBy(0, 20); performance.now() - start > 1500 ? done(scrollY) : setTimeout(step, ${n}); })(); })`)],
  timers: [16, 'ms for 30 nested setTimeout(N)', n => inPage(page('', ''), `new Promise(done => { let i = 0; const start = performance.now(); (function step() { i++ < 30 ? setTimeout(step, ${n}) : done(performance.now() - start); })(); })`)],
};

if (!positionals.length) {
  for (const [name, [size, text]] of Object.entries(cases)) console.log(`${(name + ':' + size).padEnd(18)} ${text}`);
  process.exit(0);
}
let html = '';
const server = createServer((q, a) => {
  if (q.url === '/style.css') { a.writeHead(200, { 'content-type': 'text/css' }); return a.end('.b{display:inline-block;padding:8px;color:#fff;background:#0d6efd;transition:color .15s,background-color .15s}'); }
  const buttons = q.url.startsWith('/buttons?') && Number(q.url.slice(9));
  a.writeHead(200, { 'content-type': 'text/html' });
  a.end(buttons ? '<!doctype html><link rel="stylesheet" href="style.css">' + '<a class="b">Button</a> '.repeat(buttons) : html);
});
await new Promise(done => server.listen(0, '127.0.0.1', done));
const base = `http://127.0.0.1:${server.address().port}`;
const { chromium } = createRequire(join(root, 'examples/package.json'))('playwright-core');

for (const text of positionals) {
  const [name, size] = text.split(':'), [standard, what, make] = cases[name];
  const n = Number(size ?? standard);
  let browser, stop;
  // A new browser for each case, so that the peak of memory is its own.
  if (opt.chromium) {
    const started = await chromium.launchServer({ executablePath: process.env.CHROMIUM ?? '/opt/pw-browsers/chromium' });
    globalThis.rootPid = started.process().pid;
    browser = await chromium.connect(started.wsEndpoint());
    stop = () => started.close();
  } else {
    const out = resolve(process.env.KS_OUT ?? join(root, 'out'));
    const child = spawn(join(out, 'ks-serve'), ['--port', '0', '--engine', join(out, 'ks-engine'), '--assets', join(out, 'assets')], { cwd: root });
    globalThis.rootPid = child.pid;
    let said = '';
    const endpoint = await new Promise((done, fail) => {
      child.on('exit', () => fail(new Error('ks-serve did not start: ' + said)));
      for (const s of [child.stdout, child.stderr]) s.on('data', d => { const m = /ws:\/\/\S+(?=\s)/.exec(said += d); if (m) done(m[0]); });
    });
    browser = await chromium.connectOverCDP(endpoint);
    stop = () => { child.removeAllListeners('exit'); child.kill(); };
  }
  const open = async (source, view = {}) => {
    const tab = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, ...view })).newPage();
    if (!source.startsWith('/')) html = source;
    await tab.goto(base + (source.startsWith('/') ? source : '/'));
    if (!source.startsWith('/')) await wait(200);
    return tab;
  };
  let line;
  try { const [value, note = ''] = await make(n)(open); line = `${value.toFixed(1).padStart(8)}  ${what}${note && '; ' + note}`; }
  catch (e) { line = `  FAILED  ${what}: ${e.message.split('\n')[0]}`; }
  console.log(`${opt.chromium ? 'chromium' : 'goose'} ${`${name}:${n}`.padEnd(18)}${line}`);
  await stop();
}
process.exit(0);

function peak() {
  let most = 0;
  (function look(pid) {
    try {
      most = Math.max(most, Number(/VmHWM:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))[1]) >> 10);
      for (const tid of readdirSync(`/proc/${pid}/task`)) for (const c of readFileSync(`/proc/${pid}/task/${tid}/children`, 'utf8').split(' ').filter(s => s.trim())) look(Number(c));
    } catch {} // it ended
  })(rootPid);
  return most;
}
