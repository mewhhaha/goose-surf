// Moving pages, timed from the client. Every case makes its own page.
// node tools/perf/findings/motion/repro.mjs CASE[:SIZE] ... [--chromium] [--runs 5]
// Without a case it lists them. KS_OUT is another build's `out` folder.
import { spawn } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = resolve(fileURLToPath(import.meta.url), '../../../../..');
const { values: opt, positionals } = parseArgs({ allowPositionals: true, options: {
  chromium: { type: 'boolean', default: false }, runs: { type: 'string', default: '5' } } });
const runs = Number(opt.runs);
const page = (css, body, js) => `<!doctype html><meta charset="utf-8"><style>body{margin:0;font:14px Arial}${css}</style><body>${body}<script>${js}</script>`;
const cards = (n, shadow) => page(`body{background:#f4f4f8}main{display:flex;flex-wrap:wrap;gap:12px;padding:20px}
  .c{width:180px;height:90px;padding:12px;border-radius:12px;background:#fff${shadow ? ';box-shadow:0 4px 12px #0002' : ''}}`, '<main></main>',
  `const m = document.querySelector('main'); m.innerHTML = '<div class=c>Card</div>'.repeat(${n});
  window.seek = t => [...m.children].forEach((e, i) => { e.style.transform = 'scale(' + (.8 + .19 * ((t + i / 50) % 1)) + ')'; });`);
const gradient = angle => page(`html{height:100%}body{background:linear-gradient(${angle}deg,#204060,#a06080)}#b{position:absolute;top:200px;width:120px;height:80px;background:#fc3}`,
  '<div id=b></div>', `window.seek = t => { b.style.transform = 'translateX(' + Math.round(t * 600) + 'px)'; };`);
const svg = (n, attr) => page('', '', `let h = '<svg width=1280 height=700>';
  for (let i = 0; i < ${n}; i++) h += '<rect x=' + i * 31 % 1250 + ' y=' + i * 17 % 650 + ' width=20 height=30 fill=teal ${attr} />';
  document.body.innerHTML = h + '</svg>'; const r = document.querySelector('rect');
  window.seek = t => r.setAttribute('x', Math.round(t * 600));`);
const canvas = page('', '<canvas id=c></canvas>', `c.width = innerWidth; c.height = innerHeight - 100; const x = c.getContext('2d');
  x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.fillStyle = '#36c'; window.seek = t => x.fillRect(t * 1000, 100, 20, 20);`);
const rows = page('.half{opacity:.5}', '<main></main>', `document.querySelector('main').innerHTML = Array.from({ length: 600 }, (_, i) =>
  '<div id=r' + i + '>row ' + i + ' the quick brown fox jumps over the lazy dog</div>').join('');`);
const spinner = body => page('@keyframes f{to{opacity:.3}}#s{width:30px;height:30px;background:#37c;animation:f 1s infinite alternate}.c{height:60px}',
  '<div id=s></div><main id=m></main>', `setInterval(() => {}, 50); ${body}`);

// Median time of a screenshot after each of 12 steps.
const shots = (html, options = { format: 'png' }, view = {}) => async open => {
  const { tab, cdp } = await open(html, view), times = [];
  await cdp.send('Page.captureScreenshot', options);
  for (let i = 0; i < 12; i++) {
    await cdp.send('Runtime.evaluate', { expression: `void seek(${(i + .5) / 12})` });
    const start = performance.now();
    await cdp.send('Page.captureScreenshot', options);
    times.push(performance.now() - start);
  }
  await tab.close();
  return median(times);
};
const inPage = (html, code) => async open => { const { tab } = await open(html); const v = await tab.evaluate(code); await tab.close(); return v; };
const cpu = (html, mouse) => async open => {
  const { tab } = await open(html);
  if (mouse) await tab.mouse.move(100, 300);
  await tab.waitForTimeout(300);
  const before = busy(rootPid), start = performance.now();
  await tab.waitForTimeout(1000);
  const v = 100 * (busy(rootPid) - before) / (performance.now() - start);
  await tab.close();
  return v;
};
const writes = (count, value) => `(() => { const all = Array.from({ length: ${count} }, () => document.body.appendChild(document.createElement('div')));
  const go = (from, to) => { for (let f = from; f < to; f++) all.forEach((e, i) => { ${value} }); };
  go(100, 120); const start = performance.now(); go(0, 40); return (performance.now() - start) / 40; })()`;
const sizes = { 640: [640, 400], 960: [960, 600], 1280: [1280, 800], 1920: [1920, 1080] };
const at = n => ({ viewport: { width: sizes[n][0], height: sizes[n][1] } });

const cases = {
  jpeg: [1280, 'ms a JPEG screenshot, viewport 640, 1280 or 1920 wide', n => shots(cards(20), { format: 'jpeg', quality: 80 }, at(n))],
  png: [1280, 'the same page as PNG', n => shots(cards(20), { format: 'png' }, at(n))],
  cast: [1280, 'pictures a second in a JPEG screencast', n => async open => {
    const { tab, cdp } = await open(cards(20), at(n));
    let got = 0;
    cdp.on('Page.screencastFrame', e => { got++; cdp.send('Page.screencastFrameAck', { sessionId: e.sessionId }).catch(() => {}); });
    await tab.evaluate(() => { requestAnimationFrame(function step(t) { seek(t / 3000 % 1); requestAnimationFrame(step); }); });
    await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 80 });
    await tab.waitForTimeout(300);
    const from = got, start = performance.now();
    await tab.waitForTimeout(1500);
    const v = (got - from) / (performance.now() - start) * 1000;
    await tab.close();
    return v;
  }],
  shadow: [42, 'ms a PNG, N cards with a shadow, each scaled', n => shots(cards(n, true))],
  noshadow: [42, 'the same cards without a shadow', n => shots(cards(n, false))],
  gradient: [1280, 'ms a PNG, one box moves over a 135deg gradient', n => shots(gradient(135), { format: 'png' }, at(n))],
  gradient0: [1280, 'the same over a 0deg gradient', n => shots(gradient(0), { format: 'png' }, at(n))],
  svg: [80, 'ms a PNG, N small SVG shapes with opacity, one moves', n => shots(svg(n, 'opacity=.5'))],
  svgfill: [80, 'the same with fill-opacity', n => shots(svg(n, 'fill-opacity=.5'))],
  canvas2: [1280, 'ms a PNG at scale factor 2, canvas of the viewport', n => shots(canvas, { format: 'png' }, { ...at(n), deviceScaleFactor: 2 })],
  canvas1: [1280, 'the same at scale factor 1', n => shots(canvas, { format: 'png' }, at(n))],
  observer: [100, '% of a CPU: spinner, timer, N elements in an IntersectionObserver', n => cpu(spinner(`m.innerHTML = '<div class=c>card</div>'.repeat(${n});
    const io = new IntersectionObserver(() => {}); for (const c of m.children) io.observe(c);`))],
  resize: [1, '% of a CPU: spinner, timer, a ResizeObserver', () => cpu(spinner('new ResizeObserver(() => {}).observe(m);'))],
  mouse: [1, '% of a CPU: spinner, timer, the mouse moved once', () => cpu(spinner(''), true)],
  spinner: [1, '% of a CPU: spinner and timer only', () => cpu(spinner(''))],
  transform: [300, 'ms to write style.transform on N elements, values never seen before', n => inPage(page('', '', ''), writes(n, "e.style.transform = `translate(${i + f / 7}px, ${f * 1.3 + i}px) rotate(${f * 3 + i}deg)`"))],
  left: [300, 'the same for style.left', n => inPage(page('', '', ''), writes(n, "e.style.left = i + f / 7 + 'px'"))],
  scroll: [40, 'ms of CPU for one scroll step with N view() timelines', n => async open => {
    const { tab, cdp } = await open(page('@keyframes r{from{opacity:0;transform:translateY(100px)}}.i{height:200px;margin:30px;animation:r linear both;animation-timeline:view()}', '<main id=m></main>',
      `m.innerHTML = '<div class=i>Figure</div>'.repeat(${n}); window.go = n => new Promise(r => { let i = 0; requestAnimationFrame(function k() { scrollTo(0, i++ * 20); if (i < n) requestAnimationFrame(k); else r(); }); });`));
    await tab.evaluate('go(30)');
    const before = busy(rootPid);
    await tab.evaluate('go(60)');
    const v = (busy(rootPid) - before) / 60;
    await tab.close();
    return v;
  }],
  timers: [16, 'ms for 30 nested setTimeout(N)', n => inPage(page('', '', ''), `new Promise(done => { let i = 0; const start = performance.now(); (function step() { i++ < 30 ? setTimeout(step, ${n}) : done(performance.now() - start); })(); })`)],
  first: [30, 'ms to start N transitions, the first of the page', n => inPage(page('.t{transition:transform .3s,opacity .3s}.on{transform:translateY(-8px);opacity:.5}', '', ''), starts(n, 1))],
  later: [30, 'the same after three rounds', n => inPage(page('.t{transition:transform .3s,opacity .3s}.on{transform:translateY(-8px);opacity:.5}', '', ''), starts(n, 4))],
  opacity: [1, 'ms a PNG of 600 rows of text, opacity of one row changes', () => shots(rows + '<script>window.seek = t => { r3.style.opacity = .2 + t * .7; };</script>')],
  still: [1, 'the same page with one row at opacity .5, colour of another changes', () => shots(rows + "<script>r9.className = 'half'; window.seek = t => { r3.style.color = 'rgb(' + Math.round(t * 255) + ',0,0)'; };</script>")],
  colour: [1, 'the same page without opacity, colour of one row changes', () => shots(rows + "<script>window.seek = t => { r3.style.color = 'rgb(' + Math.round(t * 255) + ',0,0)'; };</script>")],
};
function starts(n, rounds) {
  return `(() => { let took; for (let k = 0; k < ${rounds}; k++) { document.body.innerHTML = '<div class=t>x</div>'.repeat(${n}); document.body.offsetTop;
    const start = performance.now(); for (const e of document.body.children) e.className = 't on'; getComputedStyle(document.body.lastChild).opacity; took = performance.now() - start; } return took; })()`;
}
function median(list) { return list.sort((a, b) => a - b)[list.length >> 1]; }
// CPU time of a process and all that it started, in ms.
function busy(pid) {
  let sum = 0;
  try {
    for (const tid of readdirSync(`/proc/${pid}/task`)) {
      const task = `/proc/${pid}/task/${tid}/`;
      sum += Number(readFileSync(task + 'schedstat', 'utf8').split(' ')[0]) / 1e6;
      for (const child of readFileSync(task + 'children', 'utf8').split(' ').filter(s => s.trim())) sum += busy(Number(child));
    }
  } catch {} // it ended
  return sum;
}

if (!positionals.length) {
  for (const [name, [size, text]] of Object.entries(cases)) console.log(`${(name + ':' + size).padEnd(15)} ${text}`);
  process.exit(0);
}
const { chromium } = createRequire(join(root, 'examples/package.json'))('playwright-core');
let browser, rootPid, child;
if (opt.chromium) {
  const server = await chromium.launchServer({ executablePath: process.env.CHROMIUM ?? '/opt/pw-browsers/chromium' });
  rootPid = server.process().pid;
  browser = await chromium.connect(server.wsEndpoint());
} else {
  const out = resolve(process.env.KS_OUT ?? join(root, 'out'));
  child = spawn(join(out, 'ks-serve'), ['--port', '0', '--engine', join(out, 'ks-engine'), '--assets', join(out, 'assets')], { cwd: root });
  rootPid = child.pid;
  let text = '';
  const endpoint = await new Promise((done, fail) => {
    child.on('exit', () => fail(new Error('ks-serve did not start: ' + text)));
    for (const s of [child.stdout, child.stderr]) s.on('data', d => { const m = /ws:\/\/\S+(?=\s)/.exec(text += d); if (m) done(m[0]); });
  });
  browser = await chromium.connectOverCDP(endpoint);
}
const open = async (html, view) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, ...view }), tab = await context.newPage();
  await tab.setContent(html);
  return { tab: { evaluate: (...a) => tab.evaluate(...a), waitForTimeout: ms => tab.waitForTimeout(ms), mouse: tab.mouse, close: () => context.close() }, cdp: await context.newCDPSession(tab) };
};
for (const arg of positionals) {
  const [name, size] = arg.split(':'), found = cases[name];
  if (!found) { console.error(`No case ${name}`); continue; }
  const n = Number(size ?? found[0]), values = [];
  for (let i = 0; i < runs; i++) values.push(await found[2](n)(open));
  const mid = median(values);
  console.log(`${opt.chromium ? 'chromium' : 'goose   '} ${(name + ':' + n).padEnd(15)} ${mid.toFixed(2).padStart(9)}  [${values[0].toFixed(2)}..${values.at(-1).toFixed(2)}]  ${found[1]}`);
}
await browser.close();
child?.kill();
process.exit(0);
