// Turns what js-sampler wrote into functions with times, and prints them.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const INT = 1, JIT = 2, NAT = 3, SLOW = 4, OSR = 5;
const WORKS = ['', '(garbage collection)', '(parse and compile to bytecode)', '(compile to machine code)', '(read a command from ks-serve)'];
const READ = 'work:4', WASM_CALL = 'native:1550';
const ARENAS = ['objects', 'properties', 'elements', 'environments', 'variables', 'strings', 'string units'];
const WHY = ['', 'called with `new` from interpreted code', 'async function or generator', 'compiled code not allowed at that moment (debugger, retired documents, depth over 380 or over 64 arguments)',
  'not called often enough yet', 'longer than 16384 code units', '', 'compiled, but refused this call (memory short, or no fiber or stack left)', 'JIT is off',
  'has a shortcut in the engine (host_leaf) that refused this call; such functions are never compiled'];
const INLINED = 127;
const KINDS = ['Process', 'Page', 'Frame', 'Worker', 'Shared worker', 'Service worker'];
// Copying a message: postMessage and what it runs, and what makes a value of it again.
const COPIES = new Set(['postMessage', 'workerRecord', 'serialize', 'wire', 'unwire', 'deserialize']);
const RECEIVES = new Set(['unwire', 'deserialize']);
const isCopy = f => f?.kind === 'browser' && COPIES.has(f.name) && /\/(4-clone|5-window|7-frames|7-service)\.js:/.test(f.place);
// The same functions also copy for these, which is no message.
const isStore = f => !!f && (/\/(5-z-indexeddb|5-x-navigation)\.js:/.test(f.place) || f.kind === 'browser' && /^(pushState|replaceState|structuredClone)$/.test(f.name));

let names;
function constants() {
  if (names) return names;
  names = {ops: new Map(), asks: new Map()};
  for (const [, name, n] of readFileSync(root + 'src/es_compile.goose', 'utf8').matchAll(/^const (OP_\w+): i64 = (\d+);/gm)) names.ops.set(+n, name);
  for (const [, name, n] of readFileSync(root + 'src/es_jit.goose', 'utf8').matchAll(/^const JIT_REQ_(\w+): i64 = (\d+);/gm)) names.asks.set(+n, name);
  return names;
}
export const askName = kind => kind >= 100 ? `REFILL ${ARENAS[kind - 100] ?? kind - 100}` : constants().asks.get(kind) ?? `ask ${kind}`;

// Where the browser's own functions are, by template number, from the tables
// that build.sh saved. Lines of web.js are lines of the files joined into it.
const tables = new Map();
function places(out, name) {
  if (tables.has(name)) return tables.get(name);
  const map = name === 'web' ? readFileSync(out + '/web.map', 'utf8').trim().split('\n').map(s => s.split(' ')).map(([n, f]) => [+n, f]) : [[1, 'host.js']];
  const text = readFileSync(`${out}/assets/${name}.js`);
  const starts = [0], tmpls = [], pcs = [], at = [];
  for (let i = text.indexOf(10); i >= 0; i = text.indexOf(10, i + 1)) starts.push(i + 1);
  for (const line of readFileSync(`${out}/${name}.places`, 'utf8').split('\n')) {
    const [kind, a, b, c] = line.split(' ');
    if (kind === 'T') tmpls[+a] = [+b, +c];
    else if (kind === 'M') { pcs.push(+a); at.push(+b); }
  }
  const above = (list, x) => { let lo = 0, hi = list.length; while (lo < hi) { const m = (lo + hi) >> 1; if (list[m] <= x) lo = m + 1; else hi = m; } return lo; };
  const lineOf = pos => {
    const lo = above(starts, pos), [first, file] = map.findLast(([n]) => n <= lo) ?? map[0];
    return {file, line: lo - first + 1, col: pos - starts[lo - 1] + 1};
  };
  const table = {
    fn: t => tmpls[t] && tmpls[t][1] >= 0 ? lineOf(tmpls[t][1]) : null,
    site: (t, pc) => { const i = tmpls[t] ? above(pcs, tmpls[t][0] + pc - 1) - 1 : -1; return i >= 0 && pcs[i] >= tmpls[t][0] ? lineOf(at[i]) : null; },
  };
  tables.set(name, table);
  return table;
}

// What a process is: its page, frame or worker, and the frames that share it.
export function identity(proc, origin) {
  const short = url => (origin && url.startsWith(origin) ? url.slice(origin.length + 1) : url).replace(/^(blob:.*\/)[0-9a-f-]{36}$/, '$1…');
  const at = proc.docs.findLast(d => d[1] === 0) ?? proc.docs.at(-1);
  if (!at) return {what: proc.forked ? 'Process' : 'ks-serve', url: '', name: '', also: []};
  const [kind, , url, name] = at;
  return {what: KINDS[kind], url: short(url).replace(/^__script__$/, '(only a script)') || '(no URL)', name: kind === 2 ? '' : name, parent: kind === 2 ? short(name) : undefined,
    also: [...new Set(proc.docs.filter(d => d[1] !== 0).map(d => short(d[2])))]};
}
const title = i => [i.what, i.url, i.name && `"${i.name}"`, i.parent && `in ${i.parent}`].filter(Boolean).join(' ');

// One entry for each function of one process, with its times in ns.
function functions(proc, out, origin) {
  const own = places(out, proc.forked ? 'web' : 'host'), byId = new Map(), all = new Map();
  const make = (key, at) => {
    let f = all.get(key);
    if (!f) all.set(key, f = {key, self: 0, total: 0, int: 0, jit: 0, slow: 0, slowBy: {}, natives: {}, calls: 0, callsInt: 0, callsLeaf: 0, resumes: 0, osr: 0, mid: 0, compiled: 0, compiled2: 0, compileNs: 0, inlined: 0, fromJs: 0, lines: new Map(), why: Array(10).fill(0), sites: [], callers: new Map(), callees: new Map(), ...at});
    return f;
  };
  for (const r of proc.fns) {
    let f;
    if (r.id < 8) f = make('work:' + r.id, {kind: 'vm', name: WORKS[r.id] ?? '(vm)', place: ''});
    else if (r.kind === 1) f = make('native:' + r.tmpl, {kind: 'native', name: r.name || `native ${r.tmpl}`, place: `native ${r.tmpl}`});
    else if (r.kind === 2) f = make(`wasm:${r.tmpl}:${r.line}`, {kind: 'wasm', name: r.name || (r.line < 0 ? '(start values)' : `wasm-function[${r.line}]`), place: r.line < 0 ? 'wasm' : `wasm module ${r.tmpl}, function ${r.line}`});
    else if (r.kind === 3) f = make('import:' + r.name, {kind: 'wasm', imported: true, name: r.name || 'import', place: 'import, called by wasm'});
    else if (r.kind === 4) f = make('module:' + r.tmpl, {kind: 'vm', wasm: true, name: r.tmpl < 0 ? '(validate wasm)' : `(compile wasm module ${r.tmpl})`, place: r.tmpl < 0 ? '' : `${r.line} functions, ${r.srcLen} bytes`});
    else {
      let place, group, name = r.name || ((r.flags & 4096) ? '(script)' : '(anonymous)');
      if (r.prelude) { const w = own.fn(r.tmpl); place = w ? `${w.file}:${w.line}` : 'browser'; group = 'browser'; }
      else {
        let url = r.url;
        if (origin && url.startsWith(origin)) url = url.slice(origin.length + 1);
        place = `${url || '(no URL)'}:${r.line}:${r.col}`; group = 'page';
      }
      f = make(`fn:${group}:${name}:${place}:${r.prelude ? r.tmpl : r.pos}`, {kind: group, name, place, ops: r.ops, flags: r.flags, ...(r.prelude ? {} : {url: r.url, line: r.line})});
      if (r.prelude) f.tmpl = r.tmpl;
    }
    byId.set(r.id, f);
    f.callsInt += r.int; f.callsLeaf += r.leaf; f.calls += r.int + r.jit + r.leaf; f.resumes += r.resumes; f.osr += r.osr; f.mid += r.mid;
    f.compiled += r.compiled; f.compiled2 += r.compiled2; f.compileNs += r.compileNs; f.fromJs += r.fromJs;
    r.why.forEach((n, i) => f.why[i] += n);
    if (r.badOp) f.badOp = r.badOp;
  }
  const lost = make('lost', {kind: 'vm', name: '(unknown function)', place: ''});
  const of = id => byId.get(id) ?? lost;
  for (const [id, kind, n, line, col, pc] of proc.sites) {
    const f = of(id);
    if (kind === INLINED) f.inlined += n;
    else {
      const w = f.tmpl >= 0 && pc !== 0xFFFFFF ? own.site(f.tmpl, pc) : null;
      f.sites.push({kind: askName(kind), n, line: w?.line ?? line, col: w?.col ?? col});
    }
  }
  // Time by place, with --lines. A place is on the line of the last mark at or before it.
  const marks = Map.groupBy(proc.marks, m => m[0]);
  for (const [id, pc, self, total] of proc.places) {
    const f = of(id), line = marks.get(id)?.findLast(m => m[1] <= pc)?.[2] ?? f.line, l = f.lines.get(line) ?? {self: 0, total: 0};
    f.lines.set(line, {self: l.self + self, total: l.total + total});
  }
  // The tree of stacks: parents come before their children.
  const nodes = [[0, 0, 0, 0], ...proc.nodes];
  const under = nodes.map(n => n[2]);
  for (let i = nodes.length - 1; i > 0; i--) under[nodes[i][0]] += under[i];
  const fnOf = nodes.map(([, word]) => {
    const mode = word >>> 24, id = word & 0xFFFFFF;
    return !word ? null : mode === SLOW ? null : of(id);
  });
  const owner = [null], copying = [false], copy = {out: 0, in: 0, store: 0};
  for (let i = 1; i < nodes.length; i++) {
    const [parent, word, ns] = nodes[i], mode = word >>> 24, f = fnOf[i];
    owner[i] = f ?? owner[parent] ?? lost;
    const o = owner[i];
    o.self += ns;
    if (mode === INT) o.int += ns;
    else if (mode === JIT || mode === OSR) o.jit += ns;
    else if (mode === SLOW) { o.slow += ns; const k = askName(word & 0xFFFFFF); o.slowBy[k] = (o.slowBy[k] ?? 0) + ns; }
    copying[i] = copying[parent];
    if (!copying[i] && isCopy(f)) {
      copying[i] = true;
      copy[isStore(owner[parent]) || isStore(owner[nodes[parent][0]]) ? 'store' : RECEIVES.has(f.name) ? 'in' : 'out'] += under[i];
    }
    if (!f) continue;
    // Time under a function counts once, however often it is on the stack.
    let again = false, caller = owner[parent];
    for (let p = parent; p && !again; p = nodes[p][0]) again = fnOf[p] === f;
    if (!again) f.total += under[i];
    if (caller && caller !== f) {
      caller.callees.set(f, (caller.callees.get(f) ?? 0) + under[i]);
      f.callers.set(caller, (f.callers.get(caller) ?? 0) + under[i]);
    }
  }
  // Commands are read outside of any function. That is not JavaScript's time.
  const read = all.get(READ)?.total ?? 0;
  all.delete(READ);
  return {fns: [...all.values()], copy, read};
}

const ms = ns => (ns / 1e6).toFixed(ns < 1e7 ? 2 : 1);
const cut = (s, n) => s.length > n ? '…' + s.slice(1 - n) : s;
const count = n => n < 1e5 ? String(Math.round(n * 10) / 10) : n < 1e7 ? `${(n / 1e3).toFixed(0)}k` : `${(n / 1e6).toFixed(1)}M`;

export function whyNot(f) {
  const reasons = f.why.map((n, i) => [n, i]).filter(([n]) => n).sort((a, b) => b[0] - a[0]);
  return reasons.map(([n, i]) => `${count(n)}x ` + (i === 6 ? unsupported(f) : WHY[i])).join('; ');
}
function unsupported(f) {
  if (f.flags & 32) return 'constructor of a derived class, which is never compiled';
  if (f.badOp > 0) return `never compiled: uses ${constants().ops.get(f.badOp) ?? 'operation ' + f.badOp}`;
  return 'the compiler gave up';
}
function state(f) {
  if (f.kind === 'wasm') return f.imported ? '' : 'wasm';
  if (f.kind === 'native' || f.kind === 'vm') return '';
  const jit = f.calls - f.callsInt - f.callsLeaf;
  if (f.osr) return 'jit2';
  if (jit > 0 || f.mid) return f.callsInt ? 'both' : 'jit';
  if (f.compiled) return 'both';
  return f.callsInt || f.resumes ? 'interp' : 'leaf';
}

const FIXED = new Set(['tmpl', 'flags', 'badOp', 'line']);
// Every load of a page gets a process of its own. Add several up into one.
function merge(lists) {
  const all = new Map();
  const of = f => {
    let g = all.get(f.key);
    if (!g) {
      all.set(f.key, g = {...f, lines: new Map(), slowBy: {}, why: f.why.map(() => 0), sites: [], callers: new Map(), callees: new Map()});
      for (const k in g) if (typeof g[k] === 'number' && !FIXED.has(k)) g[k] = 0;
    }
    return g;
  };
  for (const f of lists.flat()) {
    const g = of(f);
    for (const k in f) if (typeof f[k] === 'number' && !FIXED.has(k)) g[k] = (g[k] ?? 0) + f[k];
    if (f.badOp) g.badOp = f.badOp;
    for (const k in f.slowBy) g.slowBy[k] = (g.slowBy[k] ?? 0) + f.slowBy[k];
    f.why.forEach((n, i) => g.why[i] += n);
    for (const [line, t] of f.lines) { const l = g.lines.get(line) ?? {self: 0, total: 0}; g.lines.set(line, {self: l.self + t.self, total: l.total + t.total}); }
    for (const x of f.sites) {
      const same = g.sites.find(y => y.kind === x.kind && y.line === x.line && y.col === x.col);
      if (same) same.n += x.n; else g.sites.push({...x});
    }
    for (const side of ['callers', 'callees']) for (const [o, n] of f[side]) { const h = of(o); g[side].set(h, (g[side].get(h) ?? 0) + n); }
  }
  return [...all.values()];
}

function printWasm(fns, js, repeat) {
  const log = console.log, of = f => f.kind === 'wasm' && f.calls, add = (l, k) => l.reduce((n, f) => n + f[k], 0);
  const own = fns.filter(f => of(f) && !f.imported), imports = fns.filter(f => of(f) && f.imported), modules = fns.filter(f => f.wasm && f.calls);
  if (!own.length && !modules.length && !imports.length) return;
  // Every export is called through a function of 5-wasm.js that calls wasmCall
  const between = fns.filter(f => f.key === WASM_CALL || f.place.startsWith('src/web/5-wasm.js') && [...f.callees.keys()].some(g => g.key === WASM_CALL));
  log(`\n  WebAssembly: ${ms(add(own, 'self') / repeat)} ms in its functions, which are always interpreted, ${ms(add(modules, 'compileNs') / repeat)} ms to read and translate modules`);
  for (const f of modules) log(`  ${ms(f.compileNs / repeat).padStart(9)} ms  ${count(f.calls / repeat)}x  ${f.name}  ${f.place}`);
  log(`  JavaScript called wasm ${count(add(own, 'fromJs') / repeat)}x, ${ms(add(between, 'self') / repeat)} ms spent between the two. wasm called JavaScript ${count(add(imports, 'calls') / repeat)}x, ${ms(add(imports, 'self') / repeat)} ms between.`);
  if (own.length) log(`  ${'self ms'.padStart(9)} ${'total ms'.padStart(9)} ${'calls'.padStart(9)} ${'from JS'.padStart(9)}  function`);
  for (const f of own.sort((a, b) => b.self - a.self).slice(0, 12)) log(`  ${ms(f.self / repeat).padStart(9)} ${ms(f.total / repeat).padStart(9)} ${count(f.calls / repeat).padStart(9)} ${count(f.fromJs / repeat).padStart(9)}  ${f.name}  ${f.place}`);
}

export function print(data, {out, origin, top = 25, repeat = 1, filter, only, host = false, detail = 8, source = () => ''}) {
  const log = console.log;
  const procs = data.procs.filter(p => host ? !p.forked && p.js > 0 : p.forked && p.samples).map(p => ({...p, is: identity(p, origin)})).filter(p => !only || only.test(title(p.is)));
  if (!procs.length) { log('No JavaScript ran while measuring.'); return []; }
  const groups = [...(repeat > 1 && !host ? Map.groupBy(procs, p => title(p.is)).values() : procs.map(p => [p]))].map(group => {
    const add = f => group.reduce((n, p) => n + f(p), 0), each = group.map(p => functions(p, out, origin));
    const read = each.reduce((n, e) => n + e.read, 0), copy = {};
    for (const k of ['out', 'in', 'store']) copy[k] = each.reduce((n, e) => n + e.copy[k], 0);
    return {is: {...group[0].is, also: [...new Set(group.flatMap(p => p.is.also))]}, pids: group.map(p => p.pid), js: add(p => p.js) - read, read, copy, cpu: add(p => p.cpu),
      samples: add(p => p.jsSamples), depth: add(p => p.depth), full: group.some(p => p.full), lostMarks: add(p => p.lostMarks), lines: group.some(p => p.lines), fns: merge(each.map(e => e.fns))};
  }).filter(g => g.js >= 5e4).sort((a, b) => KINDS.indexOf(a.is.what) - KINDS.indexOf(b.is.what));
  if (groups.length > 1) {
    log(`\n  ${'JS ms'.padStart(9)} ${'CPU ms'.padStart(9)} ${'copying'.padStart(9)}   process (copying: ms for messages, of the JS ms)`);
    for (const g of groups) log(`  ${ms(g.js / repeat).padStart(9)} ${ms(g.cpu / repeat).padStart(9)} ${ms((g.copy.out + g.copy.in) / repeat).padStart(9)}   ${title(g.is)}`);
  }
  for (const {is, pids, js, read, copy, cpu, samples, depth, full, lostMarks, lines, fns} of groups) {
    log(`\n${title(is)}, process${pids.length > 1 ? 'es' : ''} ${pids.join(', ')}: ${ms(js / repeat)} ms with JavaScript on the stack, ${ms(cpu / repeat)} ms of CPU in all${repeat > 1 ? `, per run (${repeat} runs)` : ''}. ${samples} samples.`);
    if (is.also.length) log(`  Frames that share this process: ${is.also.join(', ')}`);
    if (depth) log(`WARNING: ${depth} functions were still on the stack at the end. The page was busy, or the profiler lost track.`);
    if (full) log('WARNING: more than 32768 functions. The rest is counted as one.');
    if (lostMarks) log('WARNING: too many lines to keep. Some functions have none.');
    const sum = k => fns.filter(f => f.kind === k).reduce((n, f) => n + f.self, 0);
    const how = k => fns.filter(f => f.kind === 'page' || f.kind === 'browser').reduce((n, f) => n + f[k], 0);
    const pc = n => (100 * n / js).toFixed(1) + '%';
    log(`  by owner: page functions ${pc(sum('page'))}, src/web ${pc(sum('browser'))}, built-ins and engine calls ${pc(sum('native'))},${sum('wasm') ? ` WebAssembly ${pc(sum('wasm'))},` : ''} VM work (GC, compiling) ${pc(sum('vm'))}`);
    log(`  JS functions themselves: interpreted ${pc(how('int'))}, compiled ${pc(how('jit'))}, compiled code waiting for the VM ${pc(how('slow'))}`);
    const calls = name => { const f = fns.filter(f => isCopy(f) && f.name === name); return count(f.reduce((n, f) => n + f.calls, 0) / repeat) + (f.some(f => f.inlined) ? '+' : ''); };
    if (copy.out || copy.in) log(`  copying messages: ${ms(copy.out / repeat)} ms to send, ${ms(copy.in / repeat)} ms to receive (serialize ${calls('serialize')}x, deserialize ${calls('deserialize')}x). Reading all commands from ks-serve took ${ms(read / repeat)} ms more.`);
    if (copy.store) log(`  copying values for structuredClone, IndexedDB and history: ${ms(copy.store / repeat)} ms`);
    const shown = fns.filter(f => (f.self || f.total) && (!filter || filter.test(f.name + ' ' + f.place)));
    log(`\n  ${'self ms'.padStart(9)} ${'self'.padStart(6)} ${'total ms'.padStart(9)} ${'calls'.padStart(8)}   ${'int/jit/slow %'.padStart(14)}  ${'runs'.padEnd(6)}  function`);
    const rows = shown.sort((a, b) => b.self - a.self).slice(0, top);
    for (const f of rows) {
      const js = f.kind === 'page' || f.kind === 'browser';
      const mix = js && f.self ? [f.int, f.jit, f.slow].map(n => Math.round(100 * n / f.self)).join('/') : '';
      log(`  ${ms(f.self / repeat).padStart(9)} ${pc(f.self).padStart(6)} ${ms(f.total / repeat).padStart(9)} ${(count(f.calls / repeat) + (f.inlined ? '+' : ' ')).padStart(9)}  ${mix.padStart(14)}  ${state(f).padEnd(6)}  ${f.name}  ${cut(f.place, 70)}`);
    }
    const totals = shown.filter(f => f.kind === 'page' || f.kind === 'browser').sort((a, b) => b.total - a.total).slice(0, Math.min(top, 12));
    log('\n  Most time including what they call:');
    for (const f of totals) log(`  ${ms(f.total / repeat).padStart(9)} ${pc(f.total).padStart(6)}  ${f.name}  ${cut(f.place, 70)}`);

    printWasm(fns, js, repeat);
    // With --lines, those with a long total are of interest too: which of their lines is it?
    const hot = [...new Set(lines ? [...rows, ...shown.filter(f => f.kind === 'page').sort((a, b) => b.total - a.total).slice(0, detail)] : rows)].filter(f => f.kind === 'page' || !lines && f.kind === 'browser').slice(0, lines ? 2 * detail : detail);
    log('\n  About the hottest functions (calls into natives, why interpreted, what compiled code left for):');
    for (const f of hot) {
      log(`  ${f.name}  ${cut(f.place, 70)}`);
      const parts = m => [...m].sort((a, b) => b[1] - a[1]).slice(0, 4).filter(([, n]) => n > js / 1000).map(([g, n]) => `${g.name} ${ms(n / repeat)} ms`).join(', ');
      if (parts(f.callers)) log(`      called by: ${parts(f.callers)}`);
      if (parts(f.callees)) log(`      calls: ${parts(f.callees)}`);
      const why = whyNot(f);
      if (why) log(`      interpreted: ${why}`);
      if (f.compiled || f.compiled2) log(`      compiled ${f.compiled + f.compiled2}x in ${ms(f.compileNs)} ms${f.mid ? `, took over a running loop ${f.mid}x` : ''}${f.osr ? `, entered second-tier code ${f.osr}x` : ''}`);
      const slow = Object.entries(f.slowBy).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, n]) => `${k} ${ms(n / repeat)} ms`).join(', ');
      if (slow) log(`      waited for the VM: ${slow}`);
      const byLine = [...f.lines].filter(([, l]) => l.total > js / 1000).sort((a, b) => b[1].total - a[1].total).slice(0, 8);
      if (byLine.length) log(`      ${'self ms'.padStart(9)} ${'total ms'.padStart(9)}  line`);
      for (const [line, l] of byLine) log(`      ${ms(l.self / repeat).padStart(9)} ${ms(l.total / repeat).padStart(9)}  ${line}  ${cut(source(f.url, line), 80)}`);
      for (const s of f.sites.sort((a, b) => b.n - a.n).slice(0, 4)) log(`        left at line ${s.line || '?'}${s.line && s.col ? ':' + s.col : ''} for ${s.kind}, ${count(s.n / repeat)}x`);
    }
    const never = fns.filter(f => (f.kind === 'page' || f.kind === 'browser') && f.int > js / 200).sort((a, b) => b.int - a.int).slice(0, 12);
    if (never.length) {
      log('\n  Most interpreted time:');
      for (const f of never) log(`  ${ms(f.int / repeat).padStart(9)} ${pc(f.int).padStart(6)}  ${f.name}  ${cut(f.place, 60)}  ${whyNot(f)}`);
    }
    const left = fns.flatMap(f => f.sites.map(s => ({...s, f}))).sort((a, b) => b.n - a.n).slice(0, 10);
    if (left.length) {
      log('\n  Places that left compiled code most often:');
      for (const s of left) log(`  ${count(s.n / repeat).padStart(9)}x  ${s.kind.padEnd(16)} ${s.f.name}  ${cut(s.f.place, 60)}${s.line ? ` at line ${s.line}:${s.col}` : ''}`);
    }
  }
  return groups;
}

// For --json: the same numbers without the links between functions.
export const plain = groups => groups.map(({is, pids, js, cpu, copy, read, fns}) => ({...is, pid: pids.length > 1 ? pids.join(', ') : pids[0], js, cpu, copy, read, functions: fns.filter(f => f.self || f.total || f.calls).sort((a, b) => b.self - a.self).map(({callers, callees, why, delta, natives, key, badOp, lines, ...f}) => ({...f, ...(lines.size ? {lines: [...lines].map(([line, t]) => ({line, ...t})).sort((a, b) => a.line - b.line)} : {}), whyInterpreted: whyNot({...f, why, badOp}),
  callers: [...callers].map(([g, n]) => [g.name, g.place, n]).sort((a, b) => b[2] - a[2]).slice(0, 8)}))}));

// Stacks for speedscope or flamegraph.pl: "a;b;c microseconds"
export function folded(proc, out) {
  const label = new Map(proc.fns.map(r => [r.id, `${r.id < 8 ? WORKS[r.id] : r.name || (r.kind === 2 ? `wasm-function[${r.line}]` : r.kind === 4 ? '(compile wasm)' : 'anonymous')}${r.kind || r.id < 8 ? '' : `:${r.line}`}`.replaceAll(';', ',')]));
  const paths = [''], lines = [];
  for (const [parent, word, ns] of proc.nodes) {
    const mode = word >>> 24, id = word & 0xFFFFFF;
    const name = mode === SLOW ? `[${askName(id)}]` : label.get(id) ?? '?';
    const path = paths[parent] ? paths[parent] + ';' + name : name;
    paths.push(path);
    if (ns >= 500) lines.push(`${path} ${Math.round(ns / 1000)}`);
  }
  return lines.join('\n') + '\n';
}
