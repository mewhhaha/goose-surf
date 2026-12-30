// Time libraries that compute, in one or more builds by turns, and write a page of each for the profilers.
//   node tools/perf/findings/run3-calls/libs.mjs [NAME...] [--out DIR,DIR2] [--rounds N] [--chromium] [--pages]
// The packages go to out/run3-calls (not in the repository). Each build keeps a page open, and the builds run the case
// in turn, six times a round (3 rounds; the first run of a page is left out). Prints the median, in brackets the lower
// quartile in ms, and how many times faster than the first build by the quartile, which a busy machine moves least.
// `--pages` only writes out/run3-calls/NAME.html, whose go(N) runs the case N times.
// Compared builds need `--out`: the folder of each holds ks-serve, ks-engine and assets.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const root = resolve(import.meta.dirname, '../../../..'), dir = join(root, 'out/run3-calls');
const { values: opt, positionals } = parseArgs({ allowPositionals: true, options: {
  out: { type: 'string', default: join(root, 'out') }, rounds: { type: 'string', default: '3' },
  chromium: { type: 'boolean' }, pages: { type: 'boolean' } } });
const packages = ['minisearch@7', 'papaparse@5', 'lunr@2', 'fuse.js@7', 'acorn@8', 'lodash@4', 'markdown-it@14', 'postcss@8', 'dayjs@1', 'immutable@5', 'd3-hierarchy@3', 'd3-scale@4', 'js-yaml@4', 'esbuild@0'];
const recs = `const recs = n => Array.from({ length: n }, (_, i) => ({ id: i, name: 'Item ' + i, price: i * 1.25, active: i % 3 === 0, text: 'Some words number ' + i + ' about ' + ['trees', 'rivers', 'stones', 'birds'][i % 4] + ' and ' + ['light', 'rain', 'snow'][i % 3] }));`;
const script = `const script = Array.from({ length: 300 }, (_, i) => \`
// step \${i}
export function step\${i}(input, options = {}) {
  const { limit = \${i}, name = "s\${i}" } = options;
  let total = 0x\${i.toString(16)};
  for (const item of input) { if (item.size > limit && !item.hidden) total += item.size * 2.5; else total--; }
  switch (total % 3) { case 0: return [name, total]; case 1: return { name, total }; default: return \\\`\\\${name}: \\\${total}\\\`; }
}\`).join('');`;
const sources = {
  minisearch: `import M from 'minisearch'; ${recs} const docs = recs(2000);
    export default () => { const m = new M({ fields: ['name', 'text'], storeFields: ['name', 'price'] }); m.addAll(docs); let h = 0; for (let i = 0; i < 20; i++) h += m.search('item ' + i).slice(0, 50).length; return m.documentCount + h; };`,
  papaparse: `import P from 'papaparse'; const csv = 'id,name,price,date,note\\n' + Array.from({ length: 4000 }, (_, i) => i + ',"Item, ' + i + '",' + i * 1.5 + ',2024-01-0' + (i % 9 + 1) + ',ok').join('\\n');
    export default () => { const d = P.parse(csv, { header: true, dynamicTyping: true }).data; return d.length + JSON.stringify(d[3999]); };`,
  lunr: `import lunr from 'lunr'; ${recs} const docs = recs(500);
    export default () => { const x = lunr(function () { this.ref('id'); this.field('name'); this.field('text'); docs.forEach(d => this.add(d)); }); return x.search('trees').length + JSON.stringify(x).length; };`,
  fuse: `import Fuse from 'fuse.js'; ${recs} const docs = recs(1000);
    export default () => { const f = new Fuse(docs, { keys: ['name', 'text'], includeScore: true }); let n = 0; for (const q of ['item 12', 'rivrs', 'snow birds']) n += f.search(q).length; return n; };`,
  acorn: `import { parse } from 'acorn'; ${script} export default () => parse(script, { ecmaVersion: 2023, sourceType: 'module' }).body.length;`,
  lodash: `import _ from 'lodash'; const rows = Array.from({ length: 4000 }, (_, id) => ({ id, group: 'g' + id % 17, value: id * 7919 % 1000, tags: ['a' + id % 5, 'b'] }));
    export default () => { const copy = _.cloneDeep(rows); return _(copy).filter(r => r.value > 100).groupBy('group').mapValues(g => _.sumBy(g, 'value')).size() + _.sortBy(copy, ['group', 'value']).length + _.uniqBy(copy, 'value').length; };`,
  'markdown-it': `import MarkdownIt from 'markdown-it'; const text = Array.from({ length: 450 }, (_, i) => \`## Part \${i}\\n\\nSome *words* with \\\`code\\\` and a [link](https://example.com/\${i}).\\n\\n- one\\n- **two**\\n\\n> quoted line \${i}\\n\`).join('\\n'); const md = new MarkdownIt(); export default () => md.render(text).length;`,
  postcss: `import postcss from 'postcss'; const text = Array.from({ length: 1500 }, (_, i) => \`.a\${i} > .b, .c:hover { color: rgb(\${i % 255}, 0, 0); margin: 0 \${i}px; }\\n\`).join(''); export default () => { let n = 0; const tree = postcss.parse(text); tree.walkDecls(d => { n += d.value.length; }); return n + tree.toString().length; };`,
  dayjs: `import dayjs from 'dayjs'; export default () => { let n = 0; for (let i = 0; i < 2000; i++) n += dayjs('2024-01-15T10:00:00').add(i, 'day').startOf('month').format('YYYY-MM-DD ddd HH:mm').length; return n; };`,
  immutable: `import { Map, List } from 'immutable'; export default () => { let m = Map(), l = List(); for (let i = 0; i < 4000; i++) { m = m.set('k' + i % 700, i); l = l.push(i); } return m.size + l.map(x => x * 2).filter(x => x % 3).reduce((a, b) => a + b, 0); };`,
  'd3-tree': `import { stratify, treemap } from 'd3-hierarchy'; import { scaleLinear } from 'd3-scale'; const rows = Array.from({ length: 4000 }, (_, i) => ({ id: 'n' + i, parentId: i ? 'n' + ((i - 1) >> 2) : '', v: i % 50 + 1 }));
    export default () => { const s = scaleLinear().domain([0, 1000]).range([0, 1]); let n = 0; treemap().size([1000, 1000]).padding(1)(stratify()(rows).sum(d => d.v).sort((a, b) => b.value - a.value)).each(d => { n += s(d.x0) + s(d.y1); }); return n.toFixed(3); };`,
  'js-yaml': `import yaml from 'js-yaml'; const text = Array.from({ length: 800 }, (_, i) => \`item\${i}:\\n  name: "thing \${i}"\\n  count: \${i}\\n  tags: [a, b, c\${i}]\\n  on: true\\n\`).join(''); export default () => Object.keys(yaml.load(text)).length;`,
};
const names = positionals.length ? positionals : Object.keys(sources);
for (const name of names) if (!sources[name]) { console.error(`No case ${name}. Cases: ${Object.keys(sources).join(' ')}`); process.exit(1); }
mkdirSync(dir, { recursive: true });
if (!existsSync(join(dir, 'node_modules/esbuild'))) {
  writeFileSync(join(dir, 'package.json'), '{"private":true,"type":"module"}');
  execFileSync('npm', ['install', '--silent', '--no-audit', '--no-fund', ...packages], { cwd: dir, stdio: 'inherit' });
}
const { build } = createRequire(join(dir, 'package.json'))('esbuild');
await Promise.all(names.map(async name => {
  writeFileSync(join(dir, name + '.src.js'), sources[name]);
  await build({ entryPoints: [join(dir, name + '.src.js')], outfile: join(dir, name + '.out.js'), bundle: true, format: 'iife', globalName: 'work', platform: 'browser', define: { 'process.env.NODE_ENV': '"production"', global: 'globalThis' }, external: ['fs', 'path', 'url'], banner: { js: 'var process = { env: {} }, require = () => ({});' }, logLevel: 'error' });
  writeFileSync(join(dir, name + '.html'), `<!doctype html><body></body><script>${readFileSync(join(dir, name + '.out.js'), 'utf8').replaceAll('</script', '<\\/script')}</script>
<script>function go(n = 1) { let r; for (let i = 0; i < n; i++) r = work.default(); return r; }</script>`);
}));
if (opt.pages) process.exit();
const { chromium } = createRequire(join(root, 'examples/package.json'))('playwright-core');
const targets = [];
for (const out of opt.out.split(',').map(d => resolve(d))) {
  const host = spawn(join(out, 'ks-serve'), ['--port', '0', '--engine', join(out, 'ks-engine'), '--assets', join(out, 'assets')], { stdio: ['ignore', 'pipe', 'ignore'] });
  let text = '';
  const url = await new Promise(done => host.stdout.on('data', d => { const m = /ws:\/\/\S+(?=\s)/.exec(text += d); if (m) done(m[0]); }));
  targets.push({ label: out, host, browser: await chromium.connectOverCDP(url) });
}
if (opt.chromium) targets.push({ label: 'chromium', browser: await chromium.launch({ executablePath: process.env.CHROMIUM || '/opt/pw-browsers/chromium' }) });
targets.forEach((t, i) => console.log(`${i + 1}: ${t.label}`));
for (const name of names) {
  const content = readFileSync(join(dir, name + '.out.js'), 'utf8'), results = new Set(), times = targets.map(() => []);
  for (let round = 0; round < +opt.rounds; round++) {
    const pages = [];
    for (const { browser } of targets) {
      const page = await browser.newPage();
      await page.setContent('<!doctype html><body></body>');
      await page.addScriptTag({ content });
      await page.evaluate(() => { work.default(); });
      pages.push(page);
    }
    for (let i = 0; i < 6; i++) for (const [k, page] of pages.entries()) {
      const [ms, result] = await page.evaluate(() => { const start = performance.now(), result = work.default(); return [performance.now() - start, String(result)]; });
      times[k].push(ms); results.add(result);
    }
    for (const page of pages) await page.close();
  }
  for (const t of times) t.sort((a, b) => a - b);
  const low = times.map(t => t[t.length >> 2]), med = times.map(t => (t[(t.length - 1) >> 1] + t[t.length >> 1]) / 2);
  console.log(name.padEnd(12), times.map((t, i) => (`${med[i].toFixed(1)} (${low[i].toFixed(1)})` + (i ? ` ${(low[0] / low[i]).toFixed(2)}x` : '')).padStart(i ? 24 : 17)).join(''), results.size > 1 ? 'RESULTS DIFFER' : '');
}
for (const t of targets) { await t.browser.close(); t.host?.kill(); }
