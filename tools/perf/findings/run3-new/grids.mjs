// Placed grids beside Chromium: one small wrong case, then random ones, which count how many boxes lie elsewhere.
//   node tools/perf/findings/run3-new/grids.mjs [--seeds 1,7] [--show 0]      KS_OUT names another build's out folder
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../../../../', import.meta.url)), out = (process.env.KS_OUT || root + 'out').replace(/\/$/, '');
const { chromium } = createRequire(root + 'examples/package.json')('playwright-core');
const option = (name, or) => { const i = process.argv.indexOf(name); return i < 0 ? or : process.argv[i + 1]; };
const seeds = option('--seeds', '1,7').split(',').map(Number), show = +option('--show', 0);
let s = 1;
const R = n => { s = Math.imul(s, 1103515245) + 12345 | 0; return ((s >>> 16) & 32767) % n; }, P = (...l) => l[R(l.length)];
// The high item crosses a max-content row and two rows that need at least 10 px: what it lacks belongs to the first row.
const small = `<div class=g style="display:grid;width:300px;grid-template-rows:max-content;grid-auto-rows:minmax(10px,auto)">
<div style="grid-row:1/span 3;grid-column:1"><div style="height:60px"></div></div><div style="grid-row:1;grid-column:2">x</div></div>`;
const random = () => {
  const cols = R(4) + 2, names = R(3) === 0;
  const track = () => P('auto', '1fr', '2fr', '60px', 'minmax(30px,1fr)', 'min-content', 'fit-content(80px)', 'max-content', '20%');
  const tpl = n => Array.from({ length: n }, () => (names ? `[${P('a', 'b', 'c')}${R(2) ? ' ' + P('a', 'b', 'x-start', 'x-end') : ''}] ` : '') + track()).join(' ');
  const line = () => names && R(2) ? P('a', 'b', 'c', 'x', 'a 2', 'b -1', 'span a', 'span 2 b') : P('auto', 'auto', `${R(6) + 1}`, `-${R(4) + 1}`, `span ${R(3) + 1}`);
  const style = `display:grid;width:${200 + R(300)}px;grid-template-columns:${tpl(cols)};${R(2) ? `grid-template-rows:${tpl(R(3) + 1)};` : ''}${R(3) ? '' : `grid-auto-columns:${track()};`}grid-auto-rows:${P('auto', '30px', 'minmax(10px,auto)')};gap:${P('0', '5px', '3px 9px')};grid-auto-flow:${P('row', 'column', 'dense', 'column dense')};${R(3) ? '' : 'position:relative;'}align-items:${P('normal', 'start', 'center', 'baseline')};justify-items:${P('normal', 'end', 'center')};${R(4) ? '' : 'height:' + (100 + R(200)) + 'px;align-content:' + P('normal', 'center', 'space-between') + ';'}`;
  let h = '';
  const n = R(8) + 1;
  for (let i = 0; i < n; i++) h += `<div style="grid-column:${line()}/${line()};grid-row:${line()}/${line()};${R(6) ? '' : 'position:absolute;inset:' + P('0', 'auto', '5px') + ';'}${R(5) ? '' : 'position:relative;'}${R(5) ? '' : 'aspect-ratio:2;'}${R(6) ? '' : 'padding:4px;'}${R(5) ? '' : 'width:50%;'}">${P('x', 'word word word', '<b>bold</b> text here', '<div style="height:20px;width:30px"></div>')}</div>`;
  return `<div class=g style="${style}">${h}</div>`;
};
const groups = [['small', [small]], ...seeds.map(seed => { s = seed; return ['seed ' + seed, Array.from({ length: 400 }, random)]; })];
const boxes = async (browser, cases) => {
  const page = await (await browser.newContext({ viewport: { width: 800, height: 600 } })).newPage();
  await page.setContent('<!doctype html><style>body{margin:0;font:16px/20px monospace}.g{margin:5px}</style>' + cases.join(''));
  return page.evaluate(() => [...document.querySelectorAll('.g')].map(g => { const o = g.getBoundingClientRect(); return [[0, 0, o.width, o.height], ...[...g.children].map(e => { const r = e.getBoundingClientRect(); return [r.x - o.x, r.y - o.y, r.width, r.height]; })]; }));
};
const serve = spawn(out + '/ks-serve', ['--port', '0', '--assets', out + '/assets', '--engine', out + '/ks-engine'], { cwd: root });
const url = await new Promise(y => { let t = ''; for (const p of [serve.stdout, serve.stderr]) p.on('data', d => { t += d; const m = /ws:\/\/\S+/.exec(t); if (m) y(m[0]); }); });
const goose = await chromium.connectOverCDP(url), other = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium', args: ['--no-sandbox'] });
for (const [name, cases] of groups) {
  const a = await boxes(goose, cases), b = await boxes(other, cases);
  let bad = 0;
  for (const [i, x] of a.entries()) {
    const j = x.findIndex((r, j) => r.some((v, k) => Math.abs(v - b[i][j][k]) > 1.01));
    if (j < 0) continue;
    if (bad++ < show || name === 'small') console.log(`${name} #${i} box ${j}: goose ${x[j].map(v => +v.toFixed(1))}, chromium ${b[i][j].map(v => +v.toFixed(1))}\n  ${cases[i]}`);
  }
  console.log(`${name}: ${bad} of ${a.length} grids differ`);
}
await other.close();
serve.kill();
process.exit();
