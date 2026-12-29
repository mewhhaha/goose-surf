// What a module exports, passed on by name and with `export *` through circles,
// diamonds, aliases and clashes, against a small model of the specification.
// Passing on many names must not take time with the square of their number.
// KS_HOST names a native host; without it the Node host runs.
// --chromium checks the expectations in the browser CHROMIUM names.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const reference = process.argv.includes('--chromium');
const native = process.env.KS_HOST;
let host, browser;

const range = (n, f) => Array.from({length: n}, (_, i) => f(i));
const NAMES = ['a', 'b', 'c', 'default'];
// Each module: own names, [name, module, name there or null for all of it],
// modules it passes on with `export *`, and [module, name] that it imports.
function graph(seed) {
  let state = seed * 7919 + 1;
  const random = n => { state = Math.imul(state ^ state >>> 15, 0x2c1b3c6d) + 0x9e3779b9 | 0; return (state >>> 8) % n; };
  const n = 2 + random(6), back = random(3) === 0; // most graphs have no circles
  return range(n, i => {
    const to = () => back ? random(n) : i + 1 + random(n - i - 1), leaf = !back && i === n - 1;
    const own = [], named = [], stars = [], imports = [];
    for (const name of NAMES) {
      if (random(3) === 0) own.push(name);
      else if (!leaf && random(6) === 0) named.push([name, to(), random(5) ? NAMES[random(4)] : null]);
    }
    if (!leaf) for (let k = random(4); k--;) stars.push(to());
    if (!leaf && random(8) === 0) imports.push([to(), NAMES[random(4)]]);
    return {own, named, stars, imports};
  });
}
const source = (g, i) => [
  ...g[i].named.map(([name, m, from]) => `export ${from === null ? '*' : `{${from}`} as ${name}${from === null ? '' : '}'} from './${m}.js';`),
  ...g[i].stars.map(m => `export * from './${m}.js';`),
  ...g[i].imports.map(([m, name], k) => `import {${name} as i${k}} from './${m}.js';`),
  `ran.push(${i});`,
  ...g[i].own.map(name => `let ${name}_ = '${i}${name}'; export {${name}_ as ${name}}; later.push(() => { ${name}_ += '!'; });`),
].join('\n');

// ResolveExport and GetExportedNames, as the specification writes them.
const CLASH = 'clash';
function origin(g, m, name, seen = []) {
  if (seen.some(([a, b]) => a === m && b === name)) return null;
  seen.push([m, name]);
  if (g[m].own.includes(name)) return m + name;
  const named = g[m].named.find(e => e[0] === name);
  if (named) return named[2] === null ? 'all of ' + named[1] : origin(g, named[1], named[2], seen);
  if (name === 'default') return null;
  let found = null;
  for (const d of g[m].stars) {
    const at = origin(g, d, name, seen);
    if (at === CLASH || (at && found && at !== found)) return CLASH;
    found ??= at;
  }
  return found;
}
const names = (g, m, seen = new Set()) => {
  if (seen.has(m)) return [];
  seen.add(m);
  return [...new Set([...g[m].own, ...g[m].named.map(e => e[0]), ...g[m].stars.flatMap(d => names(g, d, seen).filter(n => n !== 'default'))])];
};
const good = at => at !== null && at !== CLASH;
const needs = (g, m) => [...new Set([...g[m].named, ...g[m].stars.map(d => [0, d]), ...g[m].imports].map((e, i) => i < g[m].named.length + g[m].stars.length ? e[1] : e[0]))];
function expected(g, order) {
  const ran = [], done = new Set();
  const out = order.map(m => {
    const all = new Set(), reach = x => { if (!all.has(x)) { all.add(x); needs(g, x).forEach(reach); } };
    reach(m);
    if ([...all].some(x => g[x].named.some(([, d, from]) => from !== null && !good(origin(g, d, from))) || g[x].imports.some(([d, name]) => !good(origin(g, d, name))))) return 'SyntaxError';
    const run = x => { if (!done.has(x)) { done.add(x); needs(g, x).forEach(run); ran.push(x); } };
    run(m);
    return names(g, m).sort().filter(name => good(origin(g, m, name))).map(name => `${name}=${origin(g, m, name).replace(/^\d.*/, '$&!')}`).join();
  });
  return {out, ran};
}
const graphs = range(400, graph);
// Chromium loses clashes in some circles of `export *`.
const CHROMIUM_DIFFERS = [105, 166, 168, 195, 228, 268, 284];
const order = (g, seed) => range(g.length, i => (i * (seed % 2 ? 1 : g.length - 1) + seed) % g.length);

async function runGraph(seed, order) {
  globalThis.ran = [];
  globalThis.later = [];
  const got = [], spaces = new Map();
  for (const m of order) try { got.push(await import(`/g${seed}/${m}.js`)); } catch (e) { got.push(e.name); }
  for (const f of later) f();
  for (let m = 0; m < order.length; m++) try { spaces.set(await import(`/g${seed}/${m}.js`), m); } catch {}
  const show = v => typeof v === 'string' ? v : 'all of ' + (spaces.get(v) ?? 'one that fails');
  const out = got.map(ns => typeof ns === 'string' ? ns : Object.keys(ns).map(k => `${k}=${show(ns[k])}`).join());
  const odd = got.some(ns => typeof ns !== 'string' && (Object.isExtensible(ns) || 'missing' in ns || ns[Symbol.toStringTag] !== 'Module'));
  return {out, ran, odd};
}

// Cases written by hand, with the words of the error.
const files = {
  '/one.js': 'export const x = 1;', '/two.js': 'export const x = 2;',
  '/clash.js': "export * from './one.js'; export * from './two.js';",
  '/wants-clash.js': "import {x} from './clash.js';",
  '/wants-none.js': "export {nothing} from './deep.js';",
  '/deep.js': "export * from './deeper.js';", '/deeper.js': "export * from './one.js'; export default 1;",
  '/wants-default.js': "import d from './deep.js';",
  '/shadow.js': "export * from './clash.js'; export const x = 3;",
  // An alias that comes back to its own module, and one that never ends
  '/alias.js': "export {y as x} from './alias.js'; export {z as y} from './alias.js'; export const z = 4;",
  '/endless.js': "export {y as x} from './endless.js'; export {x as y} from './endless.js';",
  // A circle asked from both ends: the first question must not leave half an answer.
  '/left.js': "export * from './right.js'; export * from './one.js';", '/right.js': "export * from './left.js'; export const r = 1;",
  '/waits.js': "export * from './slow.js'; export * from './one.js'; order.push('waits');", '/slow.js': "export let s = 0; await null; s = 7; order.push('slow');",
  '/mapped.js': "export * from 'bare'; export {x as y} from 'bare';",
};
const page$ = '<!doctype html><meta charset=utf-8><script type=importmap>{"imports":{"bare":"/one.js"}}</script>';
const big = {
  '/barrel': n => ({'i.js': range(n, i => `export {x${i}} from './all.js';`).join('\n'), 'all.js': range(n, i => `export const x${i} = ${i};`).join('\n')}),
  '/row': n => Object.fromEntries(range(n, i => [i ? `${i}.js` : 'i.js', (i < n - 1 ? `export * from './${i + 1}.js';` : '') + range(10, j => `export const x${i}_${j} = 1;`).join('')])),
  // Each level passes on the next one twice, so there are 2 ** n ways down.
  '/pairs': n => Object.fromEntries(range(n, i => [[i ? `a${i}.js` : 'i.js', 'a'], [`b${i}.js`, 'b']].map(([file, s]) => [file, (i < n - 1 ? `export * from './a${i + 1}.js'; export * from './b${i + 1}.js';` : '') + `export const ${s}${i} = 1;`])).flat()),
};
const answer = path => {
  if (path === '/') return page$;
  let m = /^\/g(\d+)\/(\d+)\.js$/.exec(path);
  if (m) return source(graphs[m[1]], +m[2]);
  m = /^(\/[a-z]+)(\d+)-\d+\/(.*)$/.exec(path);
  if (m) return big[m[1]](+m[2])[m[3]];
  return files[path];
};
const server = createServer((q, r) => {
  const path = q.url.split('?')[0], body = answer(path);
  r.writeHead(body === undefined ? 404 : 200, {'content-type': path === '/' ? 'text/html' : 'text/javascript'}).end(body);
}).listen(0, '127.0.0.1');
await once(server, 'listening');

try {
  if (reference) browser = await chromium.launch({executablePath: process.env.CHROMIUM});
  else {
    host = spawn(native ? resolve(native) : process.execPath, [...(native ? ['--engine', 'out/ks-engine', '--assets', 'out/assets'] : ['host/ks-serve.mjs']), '--port', '0'], {stdio: ['ignore', 'pipe', 'inherit']});
    browser = await chromium.connectOverCDP(/ws:\S+/.exec(String((await once(host.stdout, 'data'))[0]))[0]);
  }
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/`);

  let fine = 0;
  for (const [seed, g] of graphs.entries()) {
    if (reference && CHROMIUM_DIFFERS.includes(seed)) continue;
    const list = order(g, seed), want = expected(g, list), got = await page.evaluate(`(${runGraph})(${seed}, ${JSON.stringify(list)})`);
    const about = `graph ${seed}, asked ${list}:\n${g.map((_, i) => `-- ${i}.js\n${source(g, i)}`).join('\n')}\n`;
    assert.deepEqual(got.out, want.out, about);
    assert.deepEqual(got.ran, want.ran, about);
    assert.equal(got.odd, false, about);
    fine += want.out.filter(s => s !== 'SyntaxError').length;
  }
  console.log(`ok random graphs: ${fine} modules linked`);

  const hand = await page.evaluate(async () => {
    globalThis.order = [];
    const load = async (path, f = ns => ns) => { try { return f(await import(path)); } catch (e) { return `${e.name}: ${e.message}`; } };
    const show = ns => JSON.stringify(ns);
    const out = {};
    for (const p of ['wants-clash', 'wants-none', 'wants-default', 'clash', 'shadow', 'alias', 'endless', 'left', 'right', 'waits', 'mapped']) out[p] = await load(`/${p}.js`, show);
    out.order = order.join();
    return out;
  });
  const said = {
    'wants-clash': "SyntaxError: The requested module './clash.js' contains conflicting star exports for name 'x'",
    'wants-none': "SyntaxError: The requested module './deep.js' does not provide an export named 'nothing'",
    'wants-default': "SyntaxError: The requested module './deep.js' does not provide an export named 'default'",
    clash: '{}', shadow: '{"x":3}', alias: '{"x":4,"y":4,"z":4}',
    endless: 'SyntaxError', left: '{"r":1,"x":1}', right: '{"r":1,"x":1}', waits: '{"s":7,"x":1}', mapped: '{"x":1,"y":1}', order: 'slow,waits',
  };
  for (const [k, want] of Object.entries(said)) {
    // Chromium also names the module that clashes.
    if (reference && k === 'wants-clash') assert.match(hand[k], /^SyntaxError: The requested module '.\/clash.js' contains conflicting star exports for name 'x'/);
    else if (k === 'endless') assert.match(hand[k], /^SyntaxError/);
    else assert.equal(hand[k], want, k);
  }
  console.log('ok aliases, clashes, circles, waiting and mapped modules');

  // Four times the names may take four times as long, not sixteen times.
  const time = (name, n, run) => page.evaluate(async path => { const t = performance.now(), keys = Object.keys(await import(path)).length; return [performance.now() - t, keys]; }, `${name}${n}-${run}/i.js`);
  const best = async (name, n, keys) => {
    let least = Infinity;
    for (let run = 0; run < 3; run++) { const [t, got] = await time(name, n, run); assert.equal(got, keys); least = Math.min(least, t); }
    return least;
  };
  const few = await best('/barrel', 1000, 1000), many = await best('/barrel', 4000, 4000);
  assert.ok(many < few * 9 + 50, `4000 names passed on took ${many.toFixed()} ms, 1000 took ${few.toFixed()}`);
  assert.equal((await time('/row', 30, 0))[1], 300);
  const pairs = await best('/pairs', 20, 39);
  assert.ok(pairs < 5000, `20 levels of two files each took ${pairs.toFixed()} ms`);
  console.log(`ok many names: ${few.toFixed()} and ${many.toFixed()} ms, twenty levels ${pairs.toFixed()} ms`);
} finally {
  await browser?.close().catch(() => {});
  host?.kill();
}
process.exit();
