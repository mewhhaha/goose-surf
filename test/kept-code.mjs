// Compiled scripts and modules are shared by the frames that load the same
// text, kept for a while after the last of them is gone, and then freed or moved
// together. Random frames, scripts and functions are checked against what they
// must answer: from code that was shared, dropped and moved. KS_HOST names a
// native host, without it the Node host runs, and with KS_REAL Chromium does.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const real = !!process.env.KS_REAL, native = process.env.KS_HOST;
const seed = +(process.env.KS_SEED || 1), rounds = +(process.env.KS_ROUNDS || 60);

// Text k, as a classic script or a module: what it leaves in `apis` can tell
// which text it is from, where it stands, and what it counted.
const lines = k => k * 7 % 23;
const body = (k, module) => `${'\n'.repeat(lines(k))}(window.apis ||= []).push((() => { const where = () => { try { throw new Error('here'); } catch (e) { return e.stack; } };
  let count = 0;
  const tag = (s, ...v) => s, site = x => tag\`a\${x}b${k}\\n\`, other = () => tag\`a\${1}b${k}\\n\`;
  function* walk() { const step = {k: ${k}}; try { for (let i = 0; ; i++) yield step.k + '/' + i; } catch (e) { yield 'caught ' + e + step.k; } }
  const walker = walk(); walker.next();
  class Item { #secret = ${k * 1000003}; static made = ${k}.5; get secret() { return this.#secret; } }
  return {
    k: ${k}, where, site, other, walker, Item, count: () => ++count, later: () => () => 'later ${k} ' + count,
    text: () => 'text of ${k} ${'é'.repeat(k % 5)}', big: () => 12345678901234567890n + ${k}n, found: s => /^k(${k})$/.exec(s)?.[1],
    here: x => { const y = ${k}; return eval('y + x'); }, made: new Function('x', 'return x + ${k}'), nested: () => (0, eval)('(() => ${k} + 1)')(),
    bring: () => import('./dep.js'), wait: async p => { const was = ${k}; await p; return was + ' ' + where().includes('s${k}.${module ? 'mjs' : 'js'}'); },
    ${module ? 'meta: () => import.meta.url, dep: () => folder, live: () => live, bump: () => ++live,' : ''}
  };
})());
window.stop${k} = () => {
  return ${k};
};
${module ? "import {folder} from './dep.js';\nexport let live = 5; export default class {}; export * from './dep.js';" : ''}
/*${'pad '.repeat(k * 131 % 900)}*/`;
const big = (name, n) => `window.big = [${Array.from({length: n}, (_, i) => `function(){return "${name}"+${i}}`)}];`;
const server = createServer((q, r) => {
  const u = new URL(q.url, 'http://x'), k = +(/\d+/.exec(u.pathname)?.[0] ?? 0);
  const js = u.pathname.endsWith('js');
  r.setHeader('content-type', (js ? 'text/javascript' : 'text/html') + ';charset=utf-8');
  if (u.pathname === '/repeat.mjs') {
    r.setHeader('cache-control', 'max-age=600');
    r.end("export default import.meta.url + 'é'; /*" + 'é'.repeat(8192) + '*/');
  }
  else if (u.pathname.endsWith('/dep.js')) r.end('export const folder = new URL(".", import.meta.url).pathname;');
  else if (u.pathname.startsWith('/big')) r.end(big(u.pathname, 6000) + (u.searchParams.has('tag') ? 'String.raw`a`;' : ''));
  else if (u.pathname.startsWith('/mod')) r.end(big(u.pathname, 6000) + Array.from({length: 100}, (_, i) => `export function f${i}(){}`).join('\n'));
  else r.end(js ? body(k, u.pathname.endsWith('.mjs')) : '<!doctype html><title>kept code</title><body>');
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = `http://127.0.0.1:${server.address().port}`;

const inPage = (lines, real) => {
  const same = (got, want, what) => { if (JSON.stringify(got) !== JSON.stringify(want)) throw Error(`${what}: ${JSON.stringify(got)} instead of ${JSON.stringify(want)}`); };
  const frames = [], sites = new Map(), small = [];
  let kept = [];
  window.addFrame = async list => {
    const e = document.createElement('iframe');
    e.src = '/f.html';
    await new Promise(done => { e.onload = done; document.body.append(e); });
    frames.push(e);
    await addScripts(e, list);
  };
  const addScripts = async (e, list) => {
    const w = e.contentWindow;
    for (const [k, module, inline] of list) {
      const n = w.apis?.length ?? 0, s = w.document.createElement('script');
      if (module) s.type = 'module';
      const src = `/d${k}/s${k}.${module ? 'mjs' : 'js'}`;
      // Text of the page itself runs again each time.
      if (inline && !module) s.text = await (await fetch(src)).text() + '\n//# sourceURL=' + location.origin + src;
      else s.src = src;
      const done = inline && !module ? null : new Promise((ok, no) => { s.onload = ok; s.onerror = () => no(Error('no ' + src)); });
      w.document.body.append(s);
      await done;
      // The same address is one module.
      if (w.apis.length === n) { if (!module) throw Error('did not run ' + src); continue; }
      kept.push({api: w.apis.at(-1), k, module, folder: inline && !module ? '/' : `/d${k}/`, frame: e, count: 0, step: 0, live: 5, later: null});
    }
  };
  window.addMore = (i, list) => frames.length && addScripts(frames[i % frames.length], list);
  window.dropFrame = i => { if (frames.length) frames.splice(i % frames.length, 1)[0].remove(); };
  window.dropApis = (n, by) => { kept = kept.filter((x, i) => (i * 7 + n) % by); };
  // Each makes a script of its own, and most of these go again.
  window.addSmall = n => { for (let i = 0; i < 60; i++) { const v = n * 100 + i, f = (0, eval)(`(function () { return [${v}, \`${v}\`, "s${v}"]; })`); if (i % 4) small.push([f, v]); } };
  window.dropSmall = n => { for (let i = small.length - 1; i >= 0; i--) if ((i * 5 + n) % 3) small.splice(i, 1); };
  window.check = async () => {
    for (const [f, v] of small) same(f(), [v, String(v), 's' + v], 'small');
    for (const x of kept) {
      const {api, k} = x, what = `${x.module ? 'module' : 'script'} ${k}`, live = frames.includes(x.frame);
      same(api.k, k, what);
      same(api.count(), ++x.count, what + ' count');
      if (x.later) same(x.later(), `later ${k} ${x.count}`, what + ' closure');
      x.later = api.later();
      same(api.text(), `text of ${k} ${'é'.repeat(k % 5)}`, what + ' text');
      same(String(api.big()), String(12345678901234567890n + BigInt(k)), what + ' bigint');
      same(api.found('k' + k), String(k), what + ' pattern');
      same([new api.Item().secret, api.Item.made], [k * 1000003, k + .5], what + ' class');
      same([api.here(3), api.made(4)], [k + 3, k + 4], what + ' eval');
      if (live) same(api.nested(), k + 1, what + ' indirect eval');
      if (++x.step < 5) same(api.walker.next().value, `${k}/${x.walked = (x.walked ?? 0) + 1}`, what + ' generator');
      if (x.step === 5) { same(api.walker.throw('t').value, 'caught t' + k, what + ' generator throw'); }
      const s = api.site(1);
      same(s === api.site(2), true, what + ' one object for one place');
      same(s === api.other(), false, what + ' two places');
      same([[...s], [...s.raw], Object.isFrozen(s), Object.isFrozen(s.raw)], [['a', `b${k}\n`], ['a', `b${k}\\n`], true, true], what + ' template');
      if (!real && sites.has(s) && sites.get(s) !== x) throw Error(`${what}: a template object of another run`);
      if (x.site && x.site !== s) throw Error(`${what}: a new template object`);
      x.site = s; sites.set(s, x);
      const at = /s(\d+)\.m?js:(\d+):(\d+)/.exec(api.where());
      same(at?.slice(1, 3), [String(k), String(lines[k] + 1)], what + ' stack ' + api.where());
      same(String(api.where), "() => { try { throw new Error('here'); } catch (e) { return e.stack; } }", what + ' source');
      if (x.waiting) { x.go(); same(await x.waiting, k + ' true', what + ' after await'); }
      x.waiting = api.wait(new Promise(go => { x.go = go; }));
      if (x.module) {
        same(api.meta(), `${location.origin}/d${k}/s${k}.mjs`, what + ' import.meta');
        same([api.dep(), api.live(), api.bump()], [`/d${k}/`, x.live, ++x.live], what + ' bindings');
      }
      if (live) same((await api.bring()).folder, x.folder, what + ' import()');
    }
    return kept.length;
  };
};

let host, browser;
try {
  if (real) browser = await chromium.launch({executablePath: process.env.CHROMIUM, args: ['--no-sandbox']});
  else {
    host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'], {stdio: ['ignore', 'pipe', 'inherit']});
    const [line] = await once(host.stdout, 'data');
    browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  }
  const open = async () => {
    const page = await browser.newPage(), cdp = await page.context().newCDPSession(page);
    page.setDefaultTimeout(20000);
    await page.goto(origin);
    const {targetId} = (await cdp.send('Target.getTargetInfo')).targetInfo;
    return {page, cdp, collect: () => cdp.send('HeapProfiler.collectGarbage'), stats: () => cdp.send('Kitesurf.getMemoryStats', {targetId})};
  };
  {
    const {page, collect} = await open();
    await page.evaluate(`(${inPage})(${JSON.stringify(Array.from({length: 24}, (_, k) => lines(k)))}, ${real})`);
    let state = seed;
    const pick = n => { state = (Math.imul(state, 1103515245) + 12345) >>> 0; return (state >>> 8) % n; };
    const list = () => Array.from({length: 1 + pick(4)}, () => [pick(24), pick(2), pick(2)]);
    let most = 0;
    for (let i = 0; i < rounds; i++) {
      const what = pick(9), n = pick(1000);
      try {
        if (what < 3) await page.evaluate(l => addFrame(l), list());
        else if (what === 3) await page.evaluate(([n, l]) => addMore(n, l), [n, list()]);
        else if (what === 4) await page.evaluate(n => dropFrame(n), n);
        else if (what === 5) await page.evaluate(n => dropApis(n, 3), n);
        else if (what === 6) { await page.evaluate(n => addSmall(n), i); await page.evaluate(n => dropSmall(n), n); }
        else if (what === 7) await collect();
        else for (let j = 0; j < 4; j++) await page.evaluate(() => { let a = []; for (let i = 0; i < 60000; i++) a.push({i}); return a.length; });
        most = Math.max(most, await page.evaluate(() => check()));
      } catch (e) { throw Error(`seed ${seed}, round ${i}, action ${what}: ${e.message}`); }
    }
    assert(most > 8, 'functions were kept');
    console.log(`ok   ${rounds} random rounds`);
    await page.close();
  }
  {
    // The host can reuse identical UTF-8 bytes after the first frame and
    // its script have been collected. Each import still has its own URL.
    const {page, collect} = await open();
    for (let i = 0; i < 4; i++) {
      const url = origin + '/repeat.mjs?' + i;
      assert.equal(await page.evaluate(async url => {
        const frame = document.body.appendChild(document.createElement('iframe'));
        const mod = await frame.contentWindow.eval('import(' + JSON.stringify(url) + ')');
        frame.remove();
        return mod.default;
      }, url), url + 'é');
      await collect();
    }
    await page.close();
  }
  if (!real) {
    const {page, collect, stats} = await open();
    const size = async () => (await stats()).scriptBytes;
    const frame = src => page.evaluate(async src => {
      const e = document.createElement('iframe');
      e.src = '/f.html';
      await new Promise(done => { e.onload = done; document.body.append(e); });
      const s = e.contentDocument.createElement('script');
      if (src.includes('mod')) s.type = 'module';
      s.src = src;
      await new Promise(done => { s.onload = done; e.contentDocument.body.append(s); });
      if (e.contentWindow.big[7]() !== src.split('?')[0] + 7) throw Error('wrong script');
    }, src);
    const clear = () => page.evaluate(() => { for (const e of [...document.querySelectorAll('iframe')]) e.remove(); });
    const collections = async n => {
      const until = (await stats()).collections + n;
      for (let i = 0; i < 400 && (await stats()).collections < until; i++) await page.evaluate(() => { let a = []; for (let i = 0; i < 40000; i++) a.push({i}); return a.length; });
      assert((await stats()).collections >= until, 'collections');
    };
    await collect();
    const none = await size();
    await frame('/big1.js?tag');
    const one = await size() - none;
    assert(one > 300000, 'the size of one script');
    for (let i = 0; i < 6; i++) await frame('/big1.js?tag');
    assert(await size() - none < one * 1.5, 'frames share a script with a tagged template');
    await clear();
    await collections(2);
    assert(await size() - none > one * .9, 'a script stays for the next frame');
    await frame('/big1.js?tag');
    assert(await size() - none < one * 1.5, 'and is used again');
    await clear();
    await collections(12);
    assert(await size() - none < one * .5, 'but not for ever');
    console.log('ok   scripts are shared and kept');
    for (const kind of ['big', 'mod']) {
      // The second frame keeps later code alive. The first frame's code can
      // expire before the next compaction removes it from the lookup chain.
      const src = `/${kind}2.js`;
      await frame(src);
      await frame('/big3.js');
      await page.evaluate(() => document.querySelector('iframe').remove());
      await collect();
      const expired = await size();
      assert(expired - none > one * 1.8, `${kind}: expected both scripts before compaction`);
      await frame(src);
      const fresh = await size();
      assert(fresh - expired > one * .8, `${kind}: reused expired code`);
      await frame(src);
      assert(await size() - fresh < one * .5, `${kind}: failed to share the replacement`);
      await clear();
      await collect();

      for (let i = 0; i < 12; i++) { await frame(`/${kind}${i + 10}.js`); await clear(); }
      await collect();
      assert(await size() - none < one * .5, `${kind}: code of frames that are gone is freed`);
    }
    console.log('ok   code of frames that are gone is freed');
    await page.close();
  }
  {
    // What a function of the page makes is the page's, whoever calls it: compiled
    // or not, it must not keep the frame that called it when that is gone.
    const {page, collect} = await open();
    const [made, foreign] = await page.evaluate(async () => {
      const foreign = [], list = [3, 1, 2], text = 'a,b', plain = {a: 1, b: 2}, add = function (a, b) { return a + b; };
      class Entry { constructor(i) { this.i = i; } }
      const makers = {
        'object': () => ({}), 'object with values': i => ({i, twice: i * 2}), 'nested': i => ({list: [i, {i}]}),
        'array': () => [], 'array with values': i => [i, i + 1], 'rest': (...all) => all, 'instance': i => new Entry(i),
        'class': () => class { m() {} }, 'bound': i => add.bind(null, i), 'map': () => list.map(x => x + 1),
        'filter': () => list.filter(x => x > 1), 'slice': () => list.slice(1), 'split': () => text.split(','),
        'keys': () => Object.keys(plain), 'call from a built-in': i => [i].map(x => ({x}))[0],
        'JSON': () => JSON.parse('{"a":[1]}'), 'iterator result': () => list.values().next(), 'map entry': () => new Map([[1, 2]]).entries().next(),
        'regular expression': () => /a(b)/, 'match': () => /a(b)/.exec('ab'), 'split by one': () => 'a1b'.split(/\d/), 'prototype': () => (function () {}).prototype,
      };
      // And these the frame asks for itself.
      const own = {'new': 'new page.Entry', 'Reflect.construct': 'Reflect.construct(page.Entry, [])', 'bind': 'page.add.bind(null)', 'JSON': 'page.JSON.parse("{}")'};
      Object.assign(window, {Entry, add});
      window.kept = []; window.marks = [];
      for (const [name, make] of Object.entries(makers)) for (const hot of [false, true]) {
        for (let i = 0; hot && i < 20000; i++) make(i);
        for (const times of [1, 4000]) {
          const what = `${name}${hot ? ', compiled' : ''}, ${times} times`, frame = document.body.appendChild(document.createElement('iframe'));
          // Each caller is a text of its own: one that has called them all calls in a slower way.
          const call = frame.contentWindow.eval(`(make, times) => { let last; for (let i = 0; i < times; i++) last = make(i); return last; } // ${what}`);
          kept.push(call(make, times));
          if (!(kept.at(-1) instanceof Object)) foreign.push(what);
          marks.push([what, new WeakRef(frame.contentWindow.mark = {})]);
          frame.remove();
        }
      }
      for (const [name, code] of Object.entries(own)) for (const times of [1, 4000]) {
        const what = `${name} by the frame, ${times} times`, frame = document.body.appendChild(document.createElement('iframe'));
        kept.push(frame.contentWindow.eval(`(page, times) => { let last; for (let i = 0; i < times; i++) last = ${code}; return last; } // ${what}`)(window, times));
        if (!(kept.at(-1) instanceof Object)) foreign.push(what);
        marks.push([what, new WeakRef(frame.contentWindow.mark = {})]);
        frame.remove();
      }
      return [marks.length, foreign];
    });
    assert.deepEqual(foreign, [], 'what the page makes has the prototypes of the frame that called it');
    for (let i = 0; i < 5; i++) { await new Promise(done => setTimeout(done, 20)); await collect(); }
    const left = await page.evaluate(() => marks.filter(([, mark]) => mark.deref()).map(([name]) => name));
    assert.deepEqual(left, [], `frames that are kept by what a function of the page made (of ${made})`);
    console.log('ok   what the page makes does not keep the frame that called it');
    await page.close();
  }
  {
    // Places that a debugger knows stay right when code goes from under them.
    const {page, collect, cdp} = await open();
    const scripts = [], hits = [];
    const load = src => page.evaluate(async src => { const s = document.createElement('script'); s.type = src.endsWith('mjs') ? 'module' : ''; s.src = src; await new Promise(done => { s.onload = done; document.body.append(s); }); }, src);
    cdp.on('Debugger.scriptParsed', e => scripts.push(e));
    cdp.on('Debugger.paused', e => { hits.push([scripts.find(s => s.scriptId === e.callFrames[0].location.scriptId)?.url, e.callFrames[0].location.lineNumber]); cdp.send('Debugger.resume'); });
    await page.evaluate(() => { for (let i = 0; i < 200; i++) (0, eval)(`(function () { return ${i}; })`); });
    await load('/d3/s3.mjs');
    await load('/d4/s4.js');
    await cdp.send('Debugger.enable');
    const bring = ({k, m}) => page.evaluate(k => apis.find(a => a.k === k).where().split("\n")[1].replace("Object.", "").replace(/:\d+\)$/, ''), k).then(at => assert.equal(at, `    at where (${origin}/d${k}/s${k}.${m}:${lines(k) + 1}`));
    const set = [];
    for (const [k, m] of [[3, 'mjs'], [4, 'js']]) set.push((await cdp.send('Debugger.setBreakpointByUrl', {url: `${origin}/d${k}/s${k}.${m}`, lineNumber: lines(k) + 15})).breakpointId);
    for (let i = 0; i < 3; i++) {
      await collect();
      await page.evaluate(() => { for (let i = 0; i < 200; i++) (0, eval)(`(function () { return ${i}; })`); });
      for (const [k, m] of [[3, 'mjs'], [4, 'js']]) {
        await page.evaluate(k => window['stop' + k](), k);
        await bring({k, m});
      }
    }
    assert.deepEqual(hits, Array(3).fill([3, 4].map(k => [`${origin}/d${k}/s${k}.${k === 3 ? 'mjs' : 'js'}`, lines(k) + 15])).flat());
    for (const breakpointId of set) await cdp.send('Debugger.removeBreakpoint', {breakpointId});
    for (let i = 0; i < 2; i++) { await collect(); await bring({k: 3, m: 'mjs'}); await bring({k: 4, m: 'js'}); }
    assert.equal(hits.length, 6);
    console.log('ok   breakpoints stay in place');
    await page.close();
  }
} finally {
  await browser?.close().catch(() => {});
  host?.kill();
  server.close();
}
