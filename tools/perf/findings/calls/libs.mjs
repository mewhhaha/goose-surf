// Time real packages from npm on generated text, in one or more builds in turn.
//   node tools/perf/findings/calls/libs.mjs [NAME...] [--out DIR,DIR2] [--dir WORK]
// The packages go to WORK (a temporary folder by default), never into the repository.
// Set CHROMIUM to time that as well. Prints median and fastest of eight runs in ms, from four pages.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const root = resolve(import.meta.dirname, '../../../..');
const { values: opt, positionals } = parseArgs({ allowPositionals: true, options: {
  out: { type: 'string', default: join(root, 'out') }, dir: { type: 'string' } } });
const packages = ['acorn@8', 'lodash@4', 'markdown-it@14', 'js-yaml@4', 'terser@5', 'postcss@8', 'prismjs@1', 'rxjs@7', 'esbuild'];
const script = `const script = Array.from({ length: 300 }, (_, i) => \`
// step \${i}
export function step\${i}(input, options = {}) {
  const { limit = \${i}, name = "s\${i}" } = options;
  let total = 0x\${i.toString(16)};
  for (const item of input) { if (item.size > limit && !item.hidden) total += item.size * 2.5; else total--; }
  switch (total % 3) { case 0: return [name, total]; case 1: return { name, total }; default: return \\\`\\\${name}: \\\${total}\\\`; }
}\`).join('');`;
const sources = {
  acorn: `import { parse } from 'acorn'; ${script} export default () => parse(script, { ecmaVersion: 2023, sourceType: 'module' }).body.length;`,
  lodash: `import _ from 'lodash'; const rows = Array.from({ length: 4000 }, (_, id) => ({ id, group: 'g' + id % 17, value: id * 7919 % 1000, tags: ['a' + id % 5, 'b'] }));
    export default () => { let n = 0; for (let i = 0; i < 2; i++) { const copy = _.cloneDeep(rows); n += _(copy).filter(r => r.value > 100).groupBy('group').mapValues(g => _.sumBy(g, 'value')).size() + _.sortBy(copy, ['group', 'value']).length + _.uniqBy(copy, 'value').length; } return n; };`,
  'markdown-it': `import MarkdownIt from 'markdown-it'; const text = Array.from({ length: 450 }, (_, i) => \`## Part \${i}\\n\\nSome *words* with \\\`code\\\` and a [link](https://example.com/\${i}).\\n\\n- one\\n- **two**\\n\\n> quoted line \${i}\\n\`).join('\\n'); const md = new MarkdownIt(); export default () => md.render(text).length;`,
  'js-yaml': `import yaml from 'js-yaml'; const text = Array.from({ length: 800 }, (_, i) => \`item\${i}:\\n  name: "thing \${i}"\\n  count: \${i}\\n  tags: [a, b, c\${i}]\\n  on: true\\n\`).join(''); export default () => Object.keys(yaml.load(text)).length;`,
  terser: `import { minify } from 'terser'; ${script} export default async () => (await minify(script.split('// step').slice(0, 40).join('// step'), { module: true })).code.length;`,
  postcss: `import postcss from 'postcss'; const text = Array.from({ length: 2500 }, (_, i) => \`.a\${i} > .b, .c:hover { color: rgb(\${i % 255}, 0, 0); margin: 0 \${i}px; }\\n\`).join(''); export default () => { let n = 0; const tree = postcss.parse(text); tree.walkDecls(d => { n += d.value.length; }); return n + tree.toString().length; };`,
  prismjs: `import Prism from 'prismjs'; ${script} export default () => Prism.highlight(script.slice(0, 40000), Prism.languages.javascript, 'javascript').length;`,
  rxjs: `import { range, map, filter, scan, mergeMap, of } from 'rxjs'; export default () => { let last = 0; range(0, 15000).pipe(map(x => x * 3), filter(x => x % 2 === 0), mergeMap(x => of(x, x + 1)), scan((a, b) => a + b, 0)).subscribe(v => { last = v; }); return last; };`,
};
const names = positionals.length ? positionals : Object.keys(sources);
const dir = opt.dir ? resolve(opt.dir) : mkdtempSync(join(tmpdir(), 'calls-libs-'));
mkdirSync(dir, { recursive: true });
if (!existsSync(join(dir, 'package.json'))) writeFileSync(join(dir, 'package.json'), '{"private":true,"type":"module"}');
if (!existsSync(join(dir, 'node_modules/esbuild'))) execFileSync('npm', ['install', '--silent', '--no-audit', '--no-fund', ...packages], { cwd: dir, stdio: 'inherit' });
const { build } = createRequire(join(dir, 'package.json'))('esbuild');
for (const name of names) {
  writeFileSync(join(dir, name + '.src.js'), sources[name]);
  await build({ entryPoints: [join(dir, name + '.src.js')], outfile: join(dir, name + '.out.js'), bundle: true, format: 'iife', globalName: 'work', platform: 'browser', define: { 'process.env.NODE_ENV': '"production"', global: 'globalThis' }, external: ['fs', 'path', 'url'], banner: { js: 'var process = { env: {} }, require = () => ({});' }, logLevel: 'error' });
}
const { chromium } = createRequire(join(root, 'examples/package.json'))('playwright-core');
const targets = [];
for (const out of opt.out.split(',').map(d => resolve(d))) {
  const host = spawn(join(out, 'ks-serve'), ['--port', '0', '--engine', join(out, 'ks-engine'), '--assets', join(out, 'assets')], { stdio: ['ignore', 'pipe', 'ignore'] });
  let text = '';
  const url = await new Promise(done => host.stdout.on('data', d => { const m = /ws:\/\/\S+(?=\s)/.exec(text += d); if (m) done(m[0]); }));
  targets.push({ label: out, host, browser: await chromium.connectOverCDP(url) });
}
if (process.env.CHROMIUM) targets.push({ label: 'chromium', browser: await chromium.launch({ executablePath: process.env.CHROMIUM }) });
targets.forEach((t, i) => console.log(`${i + 1}: ${t.label}`));
for (const name of names) {
  const content = readFileSync(join(dir, name + '.out.js'), 'utf8'), results = new Set();
  const times = targets.map(() => []);
  for (let round = 0; round < 4; round++) for (const [i, { browser }] of targets.entries()) {
    const page = await browser.newPage();
    await page.setContent('<!doctype html><body></body>');
    await page.addScriptTag({ content });
    const [ms, result] = await page.evaluate(async () => {
      const ms = []; let result;
      for (let i = 0; i < 3; i++) { const start = performance.now(); result = await work.default(); ms.push(performance.now() - start); await new Promise(done => setTimeout(done)); }
      return [ms.slice(1), String(result)];
    });
    times[i].push(...ms); results.add(result);
    await page.close();
  }
  console.log(name.padEnd(12), times.map(t => { t.sort((a, b) => a - b); return `${((t[3] + t[4]) / 2).toFixed(1)} (${t[0].toFixed(1)})`.padStart(18); }).join(''), results.size > 1 ? 'RESULTS DIFFER' : '');
}
for (const t of targets) { await t.browser.close(); t.host?.kill(); }
