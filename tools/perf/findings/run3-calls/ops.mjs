// What single operations cost inside compiled code, in one or more builds by turns, in ns each.
//   node tools/perf/findings/run3-calls/ops.mjs [NAME...] [--out DIR,DIR2] [--chromium]
// Every case is a function with a loop. The time of the same loop without the operation is taken off.
// The lower quartile of 12 runs in one page. Takes about 15 s for one build.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
const root = resolve(import.meta.dirname, '../../../..');
const { values: opt, positionals } = parseArgs({ allowPositionals: true, options: { out: { type: 'string', default: join(root, 'out') }, chromium: { type: 'boolean' } } });
// name: [set up, the operation, base loop without it (default: nothing)]
const big = `const mk=n=>{const o={};for(let k=0;k<n;k++){const junk={a:k};o['p'+k]=junk}return o};`;
const cases = {
  'local arithmetic': ['let s=0', 's=s+i*2'],
  'own property, 3 properties': ['const o={a:1,b:2,c:3};let s=0', 's=o.c'],
  'own property, last of 36, made one after the other': ['const o={};for(let k=0;k<36;k++)o["p"+k]=k;let s=0', 's=o.p35'],
  'own property, last of 36, other objects made between': [big + 'const o=mk(36);let s=0', 's=o.p35'],
  'method of the class, object with 36 properties': [big + 'class A{m(){}};const o=Object.setPrototypeOf(mk(36),A.prototype);let s=0', 's=o.m'],
  'write to a property, last of 20, other objects made between': [big + 'const o=mk(20)', 'o.p19=i'],
  'switch, 12th case of characters': ['const v=112;let s=0', 'switch(v){case 101:s=1;break;case 102:s=2;break;case 103:s=3;break;case 104:s=4;break;case 105:s=5;break;case 106:s=6;break;case 107:s=7;break;case 108:s=8;break;case 109:s=9;break;case 110:s=10;break;case 111:s=11;break;case 112:s=12}'],
  'write to a hole of Array(n)': ['const a=Array(n)', 'a[i]=i'],
  'write to the end of an array': ['const a=[]', 'a[i]=i'],
  'undefined & 1': ['let u,s=0', 's=u&1'],
  'undefined | 1': ['let u,s=0', 's=u|1'],
  'object[text], absent': ['const o={x:1,y:2},k="toolong";let s=0', 's=o[k]'],
  'text[i] behind the end': ['const t="abc";let s=0', 's=t[7]'],
  'text.slice(1, 3)': ['const t="abcdef";let s=0', 's=t.slice(1,3)'],
  'text.charCodeAt(1)': ['const t="abcdef";let s=0', 's=t.charCodeAt(1)'],
  'text + text': ['const t="abcdef",q=";";let s=0', 's=t+q'],
  'for of map.keys()': ['const m=new Map(Array.from({length:n},(_,i)=>[i,i]));let s=0', 'WHOLE for(const k of m.keys())s=k'],
  'for of map': ['const m=new Map(Array.from({length:n},(_,i)=>[i,i]));let s=0', 'WHOLE for(const [k,v] of m)s=k'],
  'for of array': ['const m=Array.from({length:n},(_,i)=>i);let s=0', 'WHOLE for(const k of m)s=k'],
  'map.get': ['const m=new Map([["a",1],["b",2]]);let s=0', 's=m.get("b")'],
  'map.set, same key': ['const m=new Map([["a",1],["b",2]])', 'm.set("b",i)'],
  'set.add, same value': ['const m=new Set(["a","b"])', 'm.add("b")'],
  'date.getTime()': ['const d=new Date(0);let s=0', 's=d.getTime()'],
  'Math.log': ['let s=0', 's=Math.log(i)'],
  'Math.floor': ['let s=0', 's=Math.floor(i)'],
  'call of a function': ['const f=x=>x;let s=0', 's=f(i)'],
  'new, class with 3 fields set in the constructor': ['class P{constructor(a,b,c){this.a=a;this.b=b;this.c=c}};let s=0', 's=new P(i,i,i)'],
  '{a, b, c}': ['let s=0', 's={a:i,b:i,c:i}'],
  '[a, b, c]': ['let s=0', 's=[i,i,i]'],
  '() => i': ['let s=0', 's=()=>s'],
  'object, then a new property': ['let s=0', 's={};s.x=i', 's={}'],
  'array.push': ['const a=[]', 'a.push(i)'],
  'Object.keys, 3 properties': ['const o={a:1,b:2,c:3};let s=0', 's=Object.keys(o)'],
  'Object.assign({}, 3 properties)': ['const o={a:1,b:2,c:3};let s=0', 's=Object.assign({},o)'],
  'regexp.test, first letter': ['const r=/^[a-z]/;let s=0', 's=r.test("abc")'],
  'key in object': ['const o={a:1,b:2,c:3};let s=0', 's="c" in o'],
  'try and catch around nothing': ['let s=0', 'try{s=i}catch(e){}', 's=i'],
};
const names = positionals.length ? Object.keys(cases).filter(k => positionals.some(p => k.includes(p))) : Object.keys(cases);
const { chromium } = createRequire(join(root, 'examples/package.json'))('playwright-core');
const targets = [];
for (const out of opt.out.split(',').map(d => resolve(d))) {
  const host = spawn(join(out, 'ks-serve'), ['--port', '0', '--engine', join(out, 'ks-engine'), '--assets', join(out, 'assets')], { stdio: ['ignore', 'pipe', 'ignore'] });
  let text = '';
  const url = await new Promise(done => host.stdout.on('data', d => { const m = /ws:\/\/\S+(?=\s)/.exec(text += d); if (m) done(m[0]); }));
  targets.push({ host, label: out, browser: await chromium.connectOverCDP(url) });
}
if (opt.chromium) targets.push({ label: 'chromium', browser: await chromium.launch({ executablePath: process.env.CHROMIUM || '/opt/pw-browsers/chromium' }) });
targets.forEach((t, i) => console.log(`${i + 1}: ${t.label}`));
for (const name of names) {
  const [setup, op, base = ''] = cases[name], whole = op.startsWith('WHOLE '), n = 100000;
  const fn = body => `(n=>{${setup};${whole ? body : `for(let i=0;i<n;i++){${body}}`}})`;
  const code = `(()=>{const f=${fn(whole ? op.slice(6) : op)},g=${fn(base)},t=[];f(${n});g(${n});for(let r=0;r<12;r++){const a=performance.now();f(${n});const b=performance.now();g(${n});t.push((b-a)-(performance.now()-b))}t.sort((a,b)=>a-b);return t[3]/${n}*1e6})()`;
  const row = [];
  for (const { browser } of targets) { const page = await browser.newPage(); row.push(await page.evaluate(code)); await page.close(); }
  console.log(name.padEnd(62), row.map(v => v.toFixed(1).padStart(9)).join(''));
}
for (const t of targets) { await t.browser.close(); t.host?.kill(); }
