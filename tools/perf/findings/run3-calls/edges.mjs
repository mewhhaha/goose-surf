// The results that the changes proposed here could get wrong, in warm compiled code, compared with Node's.
//   node tools/perf/findings/run3-calls/edges.mjs [--out DIR,DIR2]
// Prints every case that differs. Run it on a build with a change and on one without. Takes a few seconds.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { runInNewContext } from 'node:vm';
const root = resolve(import.meta.dirname, '../../../..');
const { values: opt } = parseArgs({ options: { out: { type: 'string', default: join(root, 'out') } } });
// Each case runs in a frame of its own: some change the built-in prototypes. warm(f, ...args) compiles f first.
const cases = {
  // the property cache
  'key made after it was absent': 'const o={};for(let k=0;k<30;k++)o["p"+k]=k;const f=o=>o.late;warm(f,o);const a=f(o);o.late=5;return [a,f(o)]',
  'absent key made on the prototype': 'class A{}const o=new A;for(let k=0;k<30;k++)o["p"+k]=k;const f=o=>o.late;warm(f,o);const a=f(o);A.prototype.late=6;return [a,f(o)]',
  'key deleted, then made again': 'const o={};for(let k=0;k<30;k++)o["p"+k]=k;const f=o=>o.p20;warm(f,o);const a=f(o);delete o.p20;const b=f(o);o.p20="n";return [a,b,f(o)]',
  'last key deleted while another is absent': 'const o={};for(let k=0;k<30;k++)o["p"+k]=k;const f=o=>o.late;warm(f,o);delete o.p29;o.late=1;delete o.late;const a=f(o);o.late=2;return [a,f(o)]',
  'data property becomes a getter': 'const o={};for(let k=0;k<30;k++)o["p"+k]=k;const f=o=>o.p20;warm(f,o);Object.defineProperty(o,"p20",{get(){return "got"}});return f(o)',
  'write to a property made read-only': 'const o={};for(let k=0;k<30;k++)o["p"+k]=k;const f=(o,v)=>{o.p20=v};warm(f,o,1);Object.defineProperty(o,"p20",{writable:false});f(o,9);return o.p20',
  'write to a frozen object': 'const o={};for(let k=0;k<30;k++)o["p"+k]=k;const f=(o,v)=>{o.p20=v};warm(f,o,1);Object.freeze(o);f(o,9);return o.p20',
  'another object with the same keys in another order': 'const m=r=>{const o={},k=[...Array(30).keys()];for(const i of r?k.reverse():k){const j={};o["p"+i]=i}return o};const f=o=>o.p20;const a=m(0),b=m(1);warm(f,a);b.p20="b";return [f(a),f(b),f(a)]',
  'object[text] once Object.prototype has it': 'const f=(o,k)=>o[k];const o={a:1};warm(f,o,"zz");const a=f(o,"zz");Object.prototype.zz=7;const r=[a,f(o,"zz")];delete Object.prototype.zz;return [...r,f(o,"zz"),typeof f(o,"toString"),typeof f(o,"constructor")]',
  'keys of Object.prototype in order': 'const f=(o,k)=>o[k];warm(f,{},"zz");return Object.getOwnPropertyNames(Object.prototype)',
  // arrays
  'write to a hole with a setter on Array.prototype': 'const l=[];const f=(a,i,v)=>{g();a[i]=v};const g=()=>0;const w=[1,,3];warm(f,[1,2,3],1,2);Object.defineProperty(Array.prototype,1,{set(v){l.push(v)},get(){return "p"},configurable:true});f(w,1,9);return [l,1 in w&&Object.hasOwn(w,1)]',
  'write behind the end with a setter on Array.prototype': 'const l=[];const g=()=>0;const f=(a,i,v)=>{g();a[i]=v};warm(f,[1,2,3],1,2);Object.defineProperty(Array.prototype,3,{set(v){l.push(v)},configurable:true});const w=[1,2,3];f(w,3,9);return [l,w.length]',
  'write to a hole, own prototype': 'const l=[];const g=()=>0;const f=(a,i,v)=>{g();a[i]=v};warm(f,[1,2,3],1,2);const w=[1,,3];Object.setPrototypeOf(w,Object.create(Array.prototype,{1:{set(v){l.push(v)}}}));f(w,1,9);return [l,Object.hasOwn(w,1)]',
  'write to a sealed, a frozen and a closed array': 'const g=()=>0;const f=(a,i,v)=>{g();a[i]=v};warm(f,[1,2,3],1,2);const r=[];for(const h of ["seal","freeze","preventExtensions"]){const w=[1,,3];Object[h](w);f(w,1,9);f(w,3,9);f(w,0,8);r.push(w)}return r.map(w=>[w.length,1 in w,w[0]])',
  'write behind the end, length read-only': 'const g=()=>0;const f=(a,i,v)=>{g();a[i]=v};warm(f,[1,2,3],1,2);const w=[1,2,3];Object.defineProperty(w,"length",{writable:false});f(w,3,9);return [w.length,w[3]]',
  'array filled from the end and from the start': 'const g=()=>0;const f=(a,n)=>{for(let i=0;i<n;i++){g();a[i]=i}return a};warm(f,[],3);const a=f([],300);const b=Array(50);for(let i=49;i>=0;i--){g();b[i]=i}return [a.length,a[299],b.join(),f([],5)]',
  // bit operations
  'bit operations on undefined, null, booleans, text and objects': 'const g=()=>0;const f=(a,b)=>{g();return [a&b,a|b,a^b,a<<b,a>>b,a>>>b,a&3,a|3,a^3,a>>>0]};warm(f,1,2);const v=[undefined,null,true,false,"5",{valueOf(){return 6}},NaN,-1,2**32+3];return v.map(a=>v.map(b=>f(a,b)))',
  'bit operations on a symbol and a BigInt': 'const g=()=>0;const f=(a,b)=>{g();return a&b};warm(f,1,2);const t=(a,b)=>{try{return String(f(a,b))}catch(e){return e.name}};return [t(Symbol(),1),t(1n,1),t(3n,2n),t(undefined,1n)]',
  // iterators
  'map changed while it is read': 'const g=()=>0;const f=m=>{const r=[];for(const k of m.keys()){g();r.push(k);if(k===2){m.delete(3);m.set(9,1)}}return r};warm(f,new Map([[1,1]]));return f(new Map([[1,1],[2,2],[3,3],[4,4]]))',
  'map emptied while it is read': 'const g=()=>0;const f=m=>{const r=[];for(const k of m.values()){g();r.push(k);if(k===2){m.clear();m.set(7,7)}}return r};warm(f,new Map([[1,1]]));return f(new Map([[1,1],[2,2],[3,3]]))',
  'set read, left early and read on': 'const g=()=>0;const f=i=>{for(const k of i){g();return k}};warm(f,[1]);const i=new Set([1,2,3]).values();return [f(i),f(i),[...i],i.next(),f(i)]',
  'next of the map iterator replaced': 'const g=()=>0;const f=m=>{const r=[];for(const k of m.keys()){g();r.push(k)}return r};const m=new Map([[1,1],[2,2]]);warm(f,m);const P=Object.getPrototypeOf(m.keys());const n=P.next;let c=0;P.next=function(){c++;return n.call(this)};return [f(m),c]',
  'empty map': 'const g=()=>0;const f=m=>{let r=0;for(const k of m.keys()){g();r++}return r};warm(f,new Map([[1,1]]));return f(new Map)',
  // dates
  'method of a date replaced on it, on the prototype': 'const f=d=>d.getTime();const d=new Date(5);warm(f,d);const a=f(d);d.getTime=()=>"own";const b=f(d);const e=new Date(6);Date.prototype.getTime=()=>"proto";return [a,b,f(e)]',
  // built-ins
  'Set.add': 'const g=()=>0;const f=(s,v)=>{g();return s.add(v)};const s=new Set(["a",0,NaN]);warm(f,s,"a");const r=[f(s,"a")===s,f(s,-0)===s,f(s,NaN)===s,f(s,"b")===s];return [r,s.size,[...s].map(v=>Object.is(v,-0)?"-0":String(v))]',
  'Math.log and Math.exp': 'const f=(a)=>[Math.log(a),Math.exp(a)];warm(f,1);return [0,-0,-1,NaN,Infinity,-Infinity,1,2,10,1e-320].map(a=>f(a).map(String))',
  'text[i] behind the end once String.prototype has it': 'const g=()=>0;const f=(t,i)=>{g();return t[i]};warm(f,"abc",1);const a=[f("abc",3),f("abc",-1),f("abc",1.5)];String.prototype[7]="p";return [a,f("abc",7)]',
  // switch
  'switch over mixed kinds': 'const f=x=>{switch(x){case 1:return"one";case"1":return"text";case null:return"null";case undefined:return"undef";case true:return"true";case NaN:return"nan";case 0:return"zero"}return"none"};warm(f,1);return [1,"1",null,undefined,true,NaN,0,-0,"x",{},"1".concat("")].map(x=>f(x))',
  'switch that falls through and evaluates in order': 'const l=[];const c=v=>{l.push(v);return v};const f=x=>{let r="";switch(c(x)){case c(1):r+="1";case c(2):r+="2";break;default:r+="d";case c(3):r+="3"}return r};warm(f,1);l.length=0;return [[1,2,3,4].map(x=>f(x)),l]',
  '=== chained with ||': 'const f=(x,y)=>x===1||x==="a"||x===y||x!==x;warm(f,1,2);return [1,"a",3,NaN,undefined,null].map(x=>[f(x,3),f(x,undefined)])',
};
const page = Object.entries(cases).map(([name, code]) => [name, `(()=>{const warm=(f,...a)=>{for(let i=0;i<300;i++)f(...a)};return JSON.stringify((()=>{${code}})(),(k,v)=>v===undefined?'undefined':v!==v?'NaN':v)})()`]);
const expected = page.map(([, code]) => runInNewContext(code));
const { chromium } = createRequire(resolve(process.env.KITESURF_TEST_DEPS || join(root, 'examples'), 'package.json'))('playwright-core');
for (const out of opt.out.split(',').map(d => resolve(d))) {
  const host = spawn(join(out, 'ks-serve'), ['--port', '0', '--engine', join(out, 'ks-engine'), '--assets', join(out, 'assets')], { stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    let text = '';
    const at = await new Promise((done, fail) => { host.on('exit', () => fail(Error('the browser ended'))); host.stdout.on('data', d => { text += d; const m = /(ws|http):\/\/\S+/.exec(text); if (m) done(m[0]); }); });
    const browser = await chromium.connectOverCDP(at);
    const tab = await browser.newPage();
    const got = await tab.evaluate(codes => codes.map(code => { const f = document.body.appendChild(document.createElement('iframe')); try { return f.contentWindow.eval(code); } catch (e) { return 'threw ' + e; } finally { f.remove(); } }), page.map(x => x[1]));
    const bad = page.flatMap(([name], i) => got[i] === expected[i] ? [] : [`  ${name}\n    Node ${expected[i]}\n    here ${got[i]}`]);
    console.log(`${out}: ${page.length - bad.length} of ${page.length} as in Node`);
    if (bad.length) console.log(bad.join('\n'));
    await browser.close();
  } finally { host.kill(); }
}
