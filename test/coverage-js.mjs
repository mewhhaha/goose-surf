// Which JavaScript ran, which page.coverage reads: every answer below is Chromium's.
//   KS_HOST=out/ks-serve node test/coverage-js.mjs     (without KS_HOST: the Node host)
//   CHROMIUM=/path/to/chromium node test/coverage-js.mjs     (checks the test itself)
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
const { chromium } = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');

// name: [script, its functions with their calls, and the parts that ran another number of times]
const cases = {
  'calls': [`function used(){} function unused(){} used(); used()`,
    ['- 1', 'used 2', 'unused 0']],
  'nested functions': [`function a(){ function b(){ return () => 1 } b(); b() } a(); function z(){ return function y(){} }`,
    ['- 1', 'a 1', 'b 2', '- 0', 'z 0']],
  'names': [`var f1=function(){}, f2=()=>1; const o={a(){},b:function(){},get c(){return 1},set c(v){},async d(){},*e(){},'x y':()=>1,3:()=>3};
o.p=()=>{}; o.q={}; o.q.r=function(){}; o['k']=()=>1; o[0]=()=>2; f1(); f2(); o.c=o.c; o.p();
(function(){})(); function Big(){ this.x=()=>1 } new Big; Promise.resolve(1).then(x=>x)`,
    ['- 1', 'f1 1', 'f2 1', 'a 0', 'b 0', 'get c 1', 'set c 1', 'd 0', 'e 0', 'x y 0', '3 0', 'o.p 1', 'o.q.r 0', 'o.k 0', 'o.<computed> 0', '- 1', 'Big 1', 'Big.x 0', '- 1']],
  'classes': [`class A{} class B{constructor(x){this.x=x} m(){} static s(){} get g(){return 1} #p(){}}
class C extends B{ a=1; b=()=>2; static c=3; static { this.d=4 } #e=5; } new A; new B; new B().m(); new C().b(); B.s()`,
    ['- 1', 'B 3', 'm 1', 's 1', 'get g 0', '#p 0', '<instance_members_initializer> 1', 'b 1', '<static_initializer> 1']],
  'if and else': [`var a; function f(x){ if (x) { a=1 } else { a=2 } if (!x) a=3; return a } f(1); f(1); f(0);
function g(x){ if (x) return 1; else if (x===0) return 2; else return 3; } g(1); g(0); function h(x){ if (x) { return 1 } return 2 } h(1)`,
    ['- 1', 'f 3: { a=1 } 2 |  else { a=2 } 1 | a=3; 1', 'g 2: return 1; else if (x===0) return 2; else return 3; 1 |  else return 3; 0', 'h 1:  return 2  0']],
  'what a literal rules out': [`function f(){ if (true) { a=1 } else { a=()=>1 } if (0) a=()=>2; while(false) { a=3 } return 1 || a } var a; f()`,
    ['- 1', 'f 1:  else { a=()=>1 } 0 | a=()=>2; 0 | { a=3 } 0 | || a 0']],
  'logic': [`function f(a,b){ return a && b || a?.b?.c || (a ?? b) } f(0,1); f(1,1); f({b:{c:1}},0); function g(a){ return a ? 'yes' : 'no' } g(1); g(1); g(0); function h(a=1,{b=2}={}){ if (a && !b) return 1 } h()`,
    ['- 1', 'f 3: && b 2 | || a?.b?.c 2 | ?.c 1 | || (a ?? b) 1 | ?? b 0', "g 3: ? 'yes' 2 | : 'no' 1", 'h 1: return 1 0']],
  'loops': [`var x=0; function f(n){ for (var i=0;i<n;i++) { x++ } while (n--) x--; do { x++; if (x) continue; x-- } while (x<3); for (var k in {a:1,b:2}) { if (k=='b') break; x++ } for (k of []) { x=1 } return x } f(2); f(0)`,
    ['- 1', "f 2: { x++; if (x) continue; x-- } 4 |  x-- } 0 | { if (k=='b') break; x++ } 4 | break; x++ } 2 | { x=1 } 0"]],
  'labels': [`var x; function f(){ a: for (var p of [1,2]) for (var q of [1,2]) { if (q==2) continue a; x=1 } b: { if (x) break b; x=2 } x=3 } f()`,
    ['- 1', 'f 1: for (var q of [1,2]) { if (q==2) continue a; x=1 } 2 | { if (q==2) continue a; x=1 } 4 | continue a; x=1 } 2 |  x=2 } 0']],
  'after return': [`var x; function f(a){ if (a) { return 1; x=1 } x=2; return 2; x=()=>3; function g(){} } f(1); f(0); function h(){ throw 1; x=4 } try { h() } catch {}`,
    ['- 1', 'f 2: { return 1; x=1 } 1 |  x=1 } 0 |  x=2; return 2; 1 |  x=()=>3; function g(){}  0', 'g 0', 'h 1:  x=4  0']],
  'try': [`var x; function f(a){ try { if (a) throw 1; x=1 } catch (e) { x=2 } finally { x=3 } x=4 } f(1); f(0); f(0);
function g(){ try { return 1 } catch { x=2 } finally { x=3 } x=4 } g(); function h(){ try { x=1 } catch {} } h()`,
    ['- 1', 'f 3: throw 1; 1 |  x=1 }  2 | catch (e) { x=2 } 1', 'g 1: catch { x=2 }  0 |  x=4  0', 'h 1: catch {} 0']],
  'switch': [`var x; function f(a){ switch (a) { case 1: x=1; break; case 2: x=2; case 3: { x=3; break } default: x=4 } return x } f(1); f(2); f(2); function g(a){ switch (a) { case 1: return 1 } return 2 } g(1)`,
    ['- 1', 'f 3: case 1: x=1; break; 1 | case 2: x=2; 2 | case 3: { x=3; break } 2 | default: x=4 0', 'g 1:  return 2  0']],
  'generators': [`function* f(n){ yield 1; if (n) { yield 2 } yield 3; return 4 } [...f(0)]; f(1).next(); function* g(){ yield* f(1); yield 5; } g().next()`,
    ['- 1', 'f 3:  if (n)  1 | { yield 2 } 0 |  yield 3; return 4  1', 'g 1:  yield 5;  0']],
  'async functions': [`async function f(a){ await 1; if (a) { await 2 } return 3 } f(1); f(0); async function g(){ await new Promise(()=>{}); return 1 } g(); async function h(){ for await (const v of [1,2]) { await v } } h()`,
    ['- 1', 'f 2: { await 2 } 1', 'g 1:  return 1  0', '- 1', 'h 1: { await v } 2']],
  'code that is hot': [`function add(a,b){ return a+b } function loop(){ let s=0; for (let i=0;i<5000;i++) s=add(s,i); return s } loop(); loop(); function fib(n){ return n<2?n:fib(n-1)+fib(n-2) } fib(15);
function P(x){ this.x=x } var o={v:1,get w(){return this.v},m(){return this.w}}; for(var i=0;i<3000;i++) { new P(i); o.m() } [...Array(3000)].map((x,i)=>i).filter(x=>x>5).reduce((a,b)=>a+b)`,
    ['- 1: { new P(i); o.m() } 3000', 'add 10000', 'loop 2: s=add(s,i); 10000', 'fib 1973: ?n 987 | :fib(n-1)+fib(n-2) 986', 'P 3000', 'get w 3000', 'm 3000', '- 3000', '- 3000', '- 2993']],
  'offsets are UTF-16': [`/* é😀 */ function ü(){ return '😀' } ü(); function é(a){ if (a) { return "é😀" } return '😀é' } é(1)`,
    ['- 1', 'ü 1', "é 1:  return '😀é'  0"]],
};
const files = {
  '/a.js': 'function a(x){ if (x) return 1; return 2 } function b(){ a(0) } a(1);',
  '/m.mjs': 'import f, { g } from "./n.mjs"; export const z = () => 1; export default class { m(){} } f(); f();',
  '/n.mjs': 'export default function(){ return 1 } export function g(){} await 1;',
};
const pages = {
  '/a': '<script src=a.js></script>', '/frame': '<iframe src=/a></iframe><script>var t=1</script>',
  '/module': '<script type=module src=m.mjs></script>',
  '/inline': '<p>é</p>\n<script>function i(){ return 1 }\ni()</script><script>\n var j=()=>2; j() </script>',
};
const site = createServer((q, r) => {
  const name = decodeURIComponent(q.url.slice(1)), script = files[q.url] ?? (name.endsWith('.js') ? cases[name.slice(0, -3)]?.[0] : undefined);
  r.setHeader('content-type', (script === undefined ? 'text/html' : 'text/javascript') + ';charset=utf-8');
  r.end(script ?? '<!doctype html><title>t</title>' + (pages[q.url] ?? (cases[name] ? `<script src="/${encodeURIComponent(name)}.js"></script>` : '')));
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
const alone = async (name, run) => {
  const page = await context.newPage();
  try { await run(page, await watch(page)); console.log('ok   ' + name); } catch (e) { failed++; console.log(`FAIL ${name}\n${e.stack}`); }
  await page.close();
};
// `name calls: part times | part times`
const say = (text, { functionName, ranges: [whole, ...parts] }) => `${functionName || '-'} ${whole.count}` +
  (parts.length ? ': ' + parts.map(r => `${text.slice(r.startOffset, r.endOffset)} ${r.count}`).join(' | ') : '');
// What a session is told of the scripts of the site, by their names.
const watch = async page => {
  const s = await context.newCDPSession(page);
  const take = async () => {
    const { result, timestamp } = await s.send('Profiler.takePreciseCoverage');
    assert.equal(typeof timestamp, 'number');
    return result.filter(x => x.url.startsWith(at));
  };
  return {
    s, take, stop: () => s.send('Profiler.stopPreciseCoverage'),
    start: async options => { await s.send('Profiler.enable'); return s.send('Profiler.startPreciseCoverage', options ?? { callCount: true, detailed: true }); },
    told: async () => (await take()).map(x => [x.url.slice(at.length), ...x.functions.map(f => say(files['/' + x.url.slice(at.length)] ?? '', f))]).sort(),
  };
};

for (const [name, [text, expected]] of Object.entries(cases)) await alone(name, async (page, all) => {
  await all.start();
  await page.goto(at + encodeURIComponent(name));
  await page.waitForTimeout(20);
  const [script, ...more] = await all.take();
  assert.equal(more.length, 0);
  assert.deepEqual(script.functions.map(f => say(text, f)), expected);
  assert.deepEqual(script.functions[0].ranges[0], { startOffset: 0, endOffset: text.length, count: 1 });
  assert(script.functions.every(f => f.isBlockCoverage || !f.ranges[0].count));
});
await alone('each take starts from zero', async (page, all) => {
  await all.start(); await page.goto(at + 'a');
  assert.deepEqual(await all.told(), [['a.js', '- 1', 'a 1:  return 2  0', 'b 0']]);
  assert.deepEqual(await all.told(), []);
  await page.evaluate(() => { b(); b(); a(1); });
  assert.deepEqual(await all.told(), [['a.js', 'a 3: return 1; 1 |  return 2  2', 'b 2']]);
});
await alone('without parts, and without counts', async (page, all) => {
  await all.start({ callCount: true }); await page.goto(at + 'a'); await page.evaluate(() => { b(); b(); });
  const [{ functions }] = await all.take();
  assert.deepEqual(functions.map(f => [say('', f), f.isBlockCoverage]), [['- 1', false], ['a 3', false], ['b 2', false]]);
  await all.stop();
  await all.start({}); await page.goto(at + 'a'); await page.evaluate(() => { b(); b(); });
  assert.deepEqual(await all.told(), [['a.js', '- 1', 'a 1', 'b 1']]);
  await page.evaluate(() => b());
  assert.deepEqual(await all.told(), []);
});
await alone('parts without counts', async (page, all) => {
  await all.start({ detailed: true }); await page.goto(at + 'loops');
  assert.deepEqual((await all.take())[0].functions.map(f => say(cases.loops[0], f)), ['- 1', 'f 1:  x-- } 0 | { x=1 } 0']);
  await page.evaluate(() => f(1));
  assert.deepEqual((await all.take())[0].functions.map(f => say(cases.loops[0], f)), ['f 1:  x-- } 0 | { x=1 } 0']);
});
await alone('of a page that is there already, calls count from the start on', async (page, all) => {
  // What Chromium has optimized before the start, it doesn't count in full.
  const many = process.env.CHROMIUM ? 50 : 5000;
  await page.goto(at + 'a'); await page.evaluate(n => { for (let i = 0; i < n; i++) b(); }, many);
  await all.start();
  assert.deepEqual(await all.told(), []);
  await page.evaluate(n => { for (let i = 0; i < n; i++) b(); }, many);
  const calls = async () => (await all.take())[0].functions.map(f => [f.functionName, f.ranges[0].count]);
  assert.deepEqual(await calls(), [['a', many], ['b', many]]);
  await all.stop();
  await page.evaluate(() => b());
  await all.start(); await page.evaluate(() => { b(); b(); });
  assert.deepEqual(await calls(), [['a', 2], ['b', 2]]);
});
await alone('scripts work on after a stop', async (page, all) => {
  await all.start(); await page.goto(at + 'loops');
  const run = () => page.evaluate(() => { x = 0; let n = 0; for (let i = 0; i < 3000; i++) n += f(2); return [n, x]; });
  const before = await run();
  await all.stop();
  assert.deepEqual(await run(), before);
  await assert.rejects(all.take(), /Precise coverage has not been started/);
});
await alone('a new document starts anew, and frames count', async (page, all) => {
  await all.start();
  await page.goto(at + 'calls'); await page.goto(at + 'frame');
  await page.waitForTimeout(20);
  assert.deepEqual(await all.told(), [['a.js', '- 1', 'a 1:  return 2  0', 'b 0'], ['frame', '- 1']]);
  await page.goto('about:blank');
  assert.deepEqual(await all.told(), []);
});
await alone('modules', async (page, all) => {
  await all.start(); await page.goto(at + 'module'); await page.waitForTimeout(50);
  assert.deepEqual(await all.told(), [['m.mjs', '- 1', 'z 0', 'm 0'], ['n.mjs', '- 1', 'default 2', 'g 0']]);
});
await alone('inline scripts', async (page, all) => {
  await all.start(); await page.goto(at + 'inline');
  assert.deepEqual((await all.take()).map(x => x.functions.map(f => [f.functionName, ...f.ranges.map(r => [r.startOffset, r.endOffset, r.count])])),
    [[['', [0, 28, 1]], ['i', [0, 24, 1]]], [['', [0, 19, 1]], ['j', [8, 13, 1]]]]);
});
await alone('evaluated code, and the ids of the debugger', async (page, all) => {
  const known = new Map();
  all.s.on('Debugger.scriptParsed', e => known.set(e.scriptId, e));
  await all.s.send('Debugger.enable');
  await all.start(); await page.goto(at + 'a');
  await all.s.send('Runtime.evaluate', { expression: '(function ev(){ return 1 })() //# sourceURL=ev.js' });
  await page.evaluate(() => (0, eval)('(function inner(){ })() //# sourceURL=inner.js'));
  const { result } = await all.s.send('Profiler.takePreciseCoverage');
  assert.deepEqual(result.filter(x => !known.has(x.scriptId)), []);
  for (const [url, name] of [['ev.js', 'ev'], ['inner.js', 'inner'], [at + 'a.js', 'a']]) {
    const script = result.find(x => x.url === url), { scriptSource } = await all.s.send('Debugger.getScriptSource', { scriptId: script.scriptId });
    const { startOffset, endOffset, count } = script.functions.find(f => f.functionName === name).ranges[0];
    assert.equal(count, 1);
    assert(scriptSource.slice(startOffset, endOffset).startsWith(`function ${name}(`));
  }
});
await alone('who did not start is told so', async (page, all) => {
  const { s } = all, off = /Profiler is not enabled/, idle = /Precise coverage has not been started/;
  await assert.rejects(s.send('Profiler.startPreciseCoverage'), off);
  await assert.rejects(s.send('Profiler.stopPreciseCoverage'), off);
  await assert.rejects(all.take(), idle);
  await s.send('Profiler.enable');
  await assert.rejects(all.take(), idle);
  assert.deepEqual(await all.stop(), {});
  assert.deepEqual(Object.keys(await all.start()), ['timestamp']);
  await s.send('Profiler.disable'); await s.send('Profiler.enable');
  await assert.rejects(all.take(), idle);
});
// In Chromium the first to ask gets all.
if (!process.env.CHROMIUM) await alone('each session has its own counts, and isolated worlds have none', async (page, all) => {
  const other = await watch(page), { frameTree } = await all.s.send('Page.getFrameTree');
  await all.start(); await page.goto(at + 'a');
  await other.start(); await page.evaluate(() => b());
  assert.deepEqual(await all.told(), [['a.js', '- 1', 'a 2: return 1; return 2  1', 'b 1']]);
  await all.s.detach();
  await page.evaluate(() => b());
  const { executionContextId: contextId } = await other.s.send('Page.createIsolatedWorld', { frameId: frameTree.frame.id });
  await other.s.send('Runtime.evaluate', { contextId, expression: '(function alone(){})() //# sourceURL=alone.js' });
  const { result } = await other.s.send('Profiler.takePreciseCoverage');
  assert(!result.some(x => x.url === 'alone.js'));
  assert.deepEqual(result.find(x => x.url.endsWith('a.js')).functions.map(f => [f.functionName, f.ranges[0].count]), [['a', 2], ['b', 2]]);
});
if (!process.env.CHROMIUM) for (const how of ['a stop', 'a session that is gone']) await alone('measured scripts are freed after ' + how, async (page, all) => {
  const own = await context.newCDPSession(page);
  const used = async () => { for (let i = 0; i < 6; i++) await own.send('HeapProfiler.collectGarbage'); return (await own.send('Runtime.getHeapUsage')).usedSize; };
  await page.goto(at + 'a'); await all.start();
  const run = () => page.evaluate(() => { for (let i = 0; i < 400; i++) (0, eval)(`(() => { let s = ${i}; ${'s += 1; if (s > 5) s -= 3; '.repeat(100)} })()`); });
  const before = await used(); await run(); const measured = await used();
  await (how === 'a stop' ? all.stop() : all.s.detach());
  const after = await used(); await run();
  assert(after - before < (measured - before) / 2, [before, measured, after].join());
  assert(await used() - after < (measured - before) / 10);
});
await alone('page.coverage', async page => {
  await page.coverage.startJSCoverage();
  await page.goto(at + 'inline'); await page.goto(at + 'a');
  await page.evaluate(() => { b(); b(); });
  const [script, ...more] = await page.coverage.stopJSCoverage();
  assert.equal(more.length, 0);
  assert.equal(script.url, at + 'a.js');
  assert.equal(script.source, files['/a.js']);
  assert.deepEqual(script.functions.map(f => say(script.source, f)), ['- 1', 'a 3: return 1; 1 |  return 2  2', 'b 2']);
  await page.coverage.startJSCoverage({ resetOnNavigation: false, reportAnonymousScripts: true });
  await page.goto(at + 'a'); await page.evaluate(() => (0, eval)('var n = 1'));
  assert((await page.coverage.stopJSCoverage()).some(x => x.url === '' && x.source === 'var n = 1'));
});

await browser.close().catch(() => {});
host?.kill();
site.closeAllConnections();
site.close();
console.log(failed ? `${failed} failed` : 'all passed');
process.exitCode = failed ? 1 : 0;
