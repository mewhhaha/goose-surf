// Goose Surf beside Chromium, median of --runs (5) fresh pages for each size.
//   node tools/perf/findings/modules/run.mjs [CASE...] [--runs 5] [--only goose|chromium]
// `antd` and `mui` install packages from npm into out/modules-npm the first time. KS_OUT names another build's out folder.
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../../../../', import.meta.url)), out = (process.env.KS_OUT || root + 'out').replace(/\/$/, '');
const { chromium } = createRequire(root + 'examples/package.json')('playwright-core');
const argv = process.argv.slice(2), take = (name, or) => { const i = argv.indexOf(name); return i < 0 ? or : argv.splice(i, 2)[1]; };
const runs = +take('--runs', 5), only = take('--only');
const range = (n, f) => Array.from({ length: n }, (_, i) => f(i)), html = body => '<!doctype html><meta charset=utf-8><div id=root></div>' + body;
const js = body => html(`<script type=module>${body}</script>`), fill = range(20000, i => `function(a,b){var c=a+${i};if(c>b)return c*b;return [a,b,c].map(function(x){return x+${i}})}`).join(',');
// Loads /f.html into a new frame `n` times. Gives the time for all but the first together.
const frames = (n, keep) => `const t=[];for(let i=0;i<${n};i++){const f=document.createElement('iframe');f.src='/f.html?'+i;const s=performance.now();await new Promise(r=>{f.onload=r;document.body.append(f)});t.push(performance.now()-s);${keep ? '' : 'f.remove()'}}return t.slice(1).reduce((a,b)=>a+b)`;
const tree = (i, n) => { const kids = [1, 2, 3, 4].map(k => 4 * i + k).filter(k => k < n); return kids.map(k => `import {v as v${k}} from '/m${k}.js';`).join('') + range(12, j => `export function f${j}(a,b){const {x,y}=a;if(x>y)return b.map(q=>q*${j});return x+y+${i}}`).join('\n') + `\nexport const v=1${kids.map(k => '+v' + k).join('')};${i ? '' : 'window.done=v'}`; };
const string = body => ({ sizes: [100000, 200000, 400000], page: () => html(''), run: n => `const s='.a{color:red;margin:0 auto}'.repeat(Math.ceil(${n}/27)).slice(0,${n});let q=0;const f=(()=>{${body}})();f(s.slice(0,5000));const t=performance.now();q=f(s);window.q=q;return performance.now()-t` });
const app = (name, entry) => ({ page: () => html(`<script>t1=performance.now()</script><script src=/${name}.js></script><script>t2=performance.now()</script>`), files: () => ({ [`/${name}.js`]: bundle(name, entry) }), run: () => 'if(document.querySelectorAll("tr").length<20)throw Error("not rendered");return t2-t1' });
const start = `import React from 'react';import {createRoot} from 'react-dom/client';import {flushSync} from 'react-dom';`, show = x => `flushSync(()=>createRoot(document.getElementById('root')).render(${x}))`;
const cases = {
  // A class whose static block uses a static method written further down. Says what comes out: 1.
  'static-block': { text: true, page: () => html(''), run: () => `class A{static{this.x=A.m()}static m(){return 1}}return A.x` },
  // import {x} from a file that only passes on n names of another
  'barrel': { sizes: [500, 1000, 2000], page: () => js('import {x1} from "/i.js";window.done=1'), files: n => ({ '/i.js': range(n, i => `export {x${i}} from '/all.js';`).join('\n'), '/all.js': range(n, i => `export const x${i}=${i};`).join('\n') }) },
  // n files in a row, each with 10 names and `export *` from the next
  'star': { sizes: [20, 40, 80], page: () => js('import * as b from "/b0.js";window.done=Object.keys(b).length'), files: n => Object.fromEntries(range(n, i => [`/b${i}.js`, (i < n - 1 ? `export * from '/b${i + 1}.js';` : '') + range(10, j => `export const x${i}_${j}=1;`).join('')])) },
  // One 1.9 MB script in 13 frames, without and with one tagged template in it, and with frames that go away
  'frames-plain': { page: () => html(''), files: () => ({ '/f.html': html('<script src=/a.js></script>'), '/a.js': `window.F=[${fill}]` }), run: () => frames(13, true) },
  'frames-tagged': { page: () => html(''), files: () => ({ '/f.html': html('<script src=/a.js></script>'), '/a.js': `window.F=[${fill}];window.q=()=>String.raw\`a\`` }), run: () => frames(13, true) },
  'frames-gone': { page: () => html(''), files: () => ({ '/f.html': html('<script src=/a.js></script>'), '/a.js': `window.F=[${fill}]` }), run: () => frames(13) },
  // The same as a module. It is compiled once, so what is left is moving and comparing the text.
  'frames-module': { sizes: [1, 2, 4], page: () => html(''), files: n => ({ '/f.html': html('<script type=module src=/a.js></script>'), '/a.js': `window.F=1;/*${'some text '.repeat(n * 104858)}*/` }), run: () => frames(13) },
  // n small modules in a tree, as an app that is not bundled
  'files': { sizes: [250, 500, 1000], page: () => html('<script type=module src=/m0.js></script>'), files: n => Object.fromEntries(range(n, i => [`/m${i}.js`, tree(i, n)])) },
  // One pass over the characters of a string
  'charCodeAt': string('return s=>{let q=0;for(let i=0;i<s.length;i++)q+=s.charCodeAt(i);return q}'),
  'index': string("return s=>{let q=0;for(let i=0;i<s.length;i++)if(s[i]==='a')q++;return q}"),
  'murmur': string('return e=>{for(var t=0,o,n=0,r=e.length;r>=4;++n,r-=4)o=e.charCodeAt(n)&255|(e.charCodeAt(++n)&255)<<8|(e.charCodeAt(++n)&255)<<16|(e.charCodeAt(++n)&255)<<24,o=(o&65535)*1540483477+((o>>>16)*59797<<16),o^=o>>>24,t=(o&65535)*1540483477+((o>>>16)*59797<<16)^(t&65535)*1540483477+((t>>>16)*59797<<16);return t>>>0}'),
  // First view of a small page in real component libraries that hash and parse their CSS
  'mui': app('mui', `${start}import {Button,TextField,Card,Tabs,Tab,Checkbox,Table,TableBody,TableRow,TableCell} from '@mui/material';${show(`<Card><Tabs value={0}><Tab label="Open"/><Tab label="Done"/></Tabs><TextField label="Search"/><Button variant="contained">Add</Button><Table><TableBody>{Array.from({length:20},(_,i)=><TableRow key={i}><TableCell><Checkbox/>{i}</TableCell><TableCell>Item {i}</TableCell></TableRow>)}</TableBody></Table></Card>`)}`),
  'antd': app('antd', `${start}import * as A from 'antd';window.A=A;${show(`<A.Card title="Orders"><A.Input/><A.DatePicker/><A.Button type="primary">Add</A.Button><A.Table pagination={false} rowKey="id" columns={[{title:'Id',dataIndex:'id'},{title:'Name',dataIndex:'name'}]} dataSource={Array.from({length:20},(_,id)=>({id,name:'Item '+id}))}/></A.Card>`)}`),
  // MB of the page's process kept by 400 new versions of an 18 KB module, as hot replacement loads them
  'hot-memory': { sizes: [100, 200, 400], unit: 'MB', page: () => html(''), files: () => ({ '/hot.js': 'const memo=1;\n' + range(200, i => `export function C${i}(p){const a=[p.x,${i}];if(a[0]>3)return memo(a);return {type:'div',a}}`).join('\n') }), run: n => `for(let i=0;i<${n};i++)await import('/hot.js?t='+i)`, memory: true },
  // The same until the page dies. Only runs when named.
  'hot-crash': { text: true, named: true, page: () => html(''), files: () => cases['hot-memory'].files(), run: () => `for(let i=0;i<4000;i++)await import('/hot.js?t='+i);return 'alive after 4000'` },
};
function bundle(name, entry) {
  const dir = root + 'out/modules-npm/', file = `${dir}${name}.js`;
  if (!existsSync(dir + 'node_modules')) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(dir + 'package.json', '{"private":true}');
    execFileSync('npm', ['i', '--no-audit', '--no-fund', 'react@19', 'react-dom@19', '@mui/material@9', '@emotion/react@11', '@emotion/styled@11', 'antd@6', 'esbuild'], { cwd: dir, stdio: 'inherit' });
  }
  if (!existsSync(file)) { writeFileSync(`${dir}${name}.jsx`, entry); execFileSync(dir + 'node_modules/.bin/esbuild', [name + '.jsx', '--bundle', '--minify', '--define:process.env.NODE_ENV="production"', `--outfile=${file}`, '--log-level=error'], { cwd: dir, stdio: 'inherit' }); }
  return readFileSync(file);
}
let pages = {};
const server = createServer((q, r) => { const p = q.url.split('?')[0], body = pages[p]; r.writeHead(body === undefined ? 404 : 200, { 'content-type': p === '/' || p.endsWith('.html') ? 'text/html' : 'text/javascript' }).end(body); }).listen(0, '127.0.0.1');
await once(server, 'listening');
const url = `http://127.0.0.1:${server.address().port}/`, mid = a => a.sort((x, y) => x - y)[a.length >> 1];
const biggest = () => Math.max(...execFileSync('ps', ['-eo', 'rss=,args='], { encoding: 'utf8' }).split('\n').filter(l => /ks-engine |type=renderer/.test(l)).map(l => parseInt(l) / 1024), 0);
async function open(kind) {
  if (kind === 'chromium') return { browser: await chromium.launch({ executablePath: process.env.CHROMIUM || '/opt/pw-browsers/chromium' }) };
  const host = spawn(out + '/ks-serve', ['--port', '0', '--engine', out + '/ks-engine', '--assets', out + '/assets'], { stdio: ['ignore', 'pipe', 'inherit'] });
  return { host, browser: await chromium.connectOverCDP(/ws:\S+/.exec(String((await once(host.stdout, 'data'))[0]))[0]) };
}
for (const [name, c] of Object.entries(cases)) {
  if (argv.length ? !argv.includes(name) : c.named) continue;
  for (const kind of ['goose', 'chromium']) if (!only || only === kind) {
    const said = [];
    for (const n of c.sizes ?? [1]) {
      pages = { ...c.files?.(n), '/': c.page(n) };
      const got = [];
      let { browser, host } = await open(kind);
      for (let i = 0; i < (c.text ? 1 : runs); i++) try {
        const page = await browser.newPage(), before = c.memory ? biggest() : 0, t = performance.now();
        await page.goto(url);
        const loaded = performance.now() - t, v = c.run ? await page.evaluate(`(async()=>{${c.run(n)}})()`) : await page.evaluate('window.done') ? loaded : NaN;
        got.push(c.memory ? biggest() - before : v);
        await page.close();
        if (c.memory) { await browser.close(); host?.kill(); ({ browser, host } = await open(kind)); }
      } catch (e) { got.push(e.message.split('\n')[0]); break; }
      said.push(!c.text && typeof got.at(-1) === 'number' ? (mid(got) < 10 ? mid(got).toFixed(1) : mid(got).toFixed(0)) : got.at(-1));
      await browser.close().catch(() => {}); host?.kill();
    }
    console.log(name.padEnd(14), kind.padEnd(9), said.join(' / '), c.text ? '' : c.unit ?? 'ms', c.sizes ? ` for ${c.sizes.join(' / ')}` : '');
  }
}
server.close(); process.exit();
