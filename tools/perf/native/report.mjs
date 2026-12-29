// Turn a recorded profile into tables and folded stacks.
//   node tools/perf/native/report.mjs RUN_DIR [--phase eval] [--proc page|factory|host|all] [--callers NAME] [--top 40]
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

export const reportOptions = {
  phase: { type: 'string' },                   // only samples taken during this phase
  proc: { type: 'string', default: 'all' },    // page, factory, host or all
  callers: { type: 'string' },                 // show who calls the functions that match, and what they call
  top: { type: 'string', default: '25' },
  inlines: { type: 'boolean' },                // list the runtime's inlined helpers on their own, not as their caller's time
  kernel: { type: 'boolean' },                 // sample the kernel too (when recording)
};

const big = { maxBuffer: 2 ** 31 - 1, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] };

function jitCode(dir) {
  const byPid = new Map();
  for (const m of readFileSync(join(dir, 'stderr.log'), 'utf8').matchAll(/KSJIT (\d+) (\d+) ([0-9a-f]+) (\d+) (\d) (\d) (-?\d+) (\S+)/g)) {
    const [, time, pid, addr, len, tier, lib, at, name] = m;
    const start = parseInt(addr, 16);
    if (!byPid.has(+pid)) byPid.set(+pid, []);
    const text = tier === '0' ? 'jit:[call-stub]' : `${lib === '1' ? 'jslib' : 'js'}:${name}@${at}`;
    byPid.get(+pid).push({ time: +time, start, end: start + +len, name: text });
  }
  return byPid;
}

// Expand the functions that clang inlined, from the line tables. Returns
// `function+offset` -> names, innermost first.
function inlined(file, places, files) {
  const address = new Map(), twice = new Set();
  for (const line of execFileSync('nm', ['--defined-only', file], big).split('\n')) {
    const [at, kind, name] = line.split(' ');
    if (!/^[tTwW]$/.test(kind ?? '')) continue;
    if (address.has(name)) twice.add(name);
    address.set(name, parseInt(at, 16));
  }
  const ask = [...places].map(p => { const i = p.lastIndexOf('+'); return [p, p.slice(0, i), parseInt(p.slice(i + 1), 16)]; })
    .filter(([, f]) => address.has(f) && !twice.has(f));
  const input = ask.map(([, f, off]) => '0x' + (address.get(f) + off).toString(16)).join('\n') + '\n';
  const text = execFileSync('llvm-symbolizer', ['--obj=' + file, '--inlines', '--functions=linkage', '--output-style=JSON'],
    { ...big, input, stdio: ['pipe', 'pipe', 'ignore'] });
  const found = new Map();
  text.trim().split('\n').forEach((line, i) => {
    const frames = (JSON.parse(line).Symbol ?? []).filter(s => s.FunctionName);
    for (const s of frames) if (s.FileName) files.set(s.FunctionName, `${s.FileName}:${s.StartLine || ""}`);
    const names = frames.map(s => s.FunctionName);
    if (names.length > 1 && names.at(-1) === ask[i][1]) found.set(ask[i][0], names);
  });
  return found;
}

function load(dir, meta) {
  const text = execFileSync(meta.perf, ['script', '-i', join(dir, 'perf.data'), '--ns', '--no-inline', '--show-task-events',
    '-F', 'comm,pid,tid,time,event,ip,sym,symoff,dso'], big);
  const jit = jitCode(dir), parent = new Map(), comm = new Map(), samples = [], engine = new Set();
  let stack;
  for (const line of text.split('\n')) {
    if (!line) { stack = null; continue; }
    if (stack && /^\s+[0-9a-f]+ /.test(line)) {
      const m = /^\s+([0-9a-f]+) (.*) \((.*)\)$/.exec(line);
      if (m) stack.push([parseInt(m[1], 16), m[2], m[3]]);
      continue;
    }
    const fork = /PERF_RECORD_FORK\((\d+):\d+\):\((\d+):\d+\)/.exec(line);
    if (fork) { if (fork[1] !== fork[2]) parent.set(+fork[1], +fork[2]); continue; }
    if (/PERF_RECORD_/.test(line)) continue;
    const m = /^\s*(.+?)\s+(\d+)\/(\d+)\s+(\d+)\.(\d+):/.exec(line);
    if (!m) continue;
    samples.push({ pid: +m[2], tid: +m[3], comm: m[1], time: +(m[4] + m[5].padEnd(9, '0')), stack: stack = [] });
    comm.set(+m[2], m[1]);
    if (m[1] === 'ks-engine') engine.add(+m[2]);
  }
  // A page inherits the code that the factory compiled before the fork.
  const jitName = (pid, ip, time) => {
    for (let p = pid; p; p = parent.get(p)) {
      const code = jit.get(p);
      if (code) for (let i = code.length - 1; i >= 0; i--) if (code[i].time <= time && ip >= code[i].start && ip < code[i].end) return code[i].name;
    }
  };
  const wanted = new Map();
  const symbol = f => f[1].replace(/ \[clone.*/, '');
  for (const s of samples) s.stack.forEach((f, i) => {
    if (!/\/ks-(engine|serve)$/.test(f[2]) || !f[1].includes('+0x')) return;
    // The address in a caller is that of the instruction after the call.
    const at = symbol(f).lastIndexOf('+');
    f[3] = symbol(f).slice(0, at) + '+' + (parseInt(symbol(f).slice(at + 1), 16) - (i ? 1 : 0)).toString(16);
    if (!wanted.has(f[2])) wanted.set(f[2], new Set());
    wanted.get(f[2]).add(f[3]);
  });
  const expand = new Map(), files = new Map();
  try { for (const [file, places] of wanted) expand.set(file, inlined(file, places, files)); }
  catch (e) { console.error('Functions that clang inlined are missing, llvm-symbolizer failed:', e.message); }
  let cut = 0;
  for (const s of samples) {
    if (s.stack.length >= 126) cut++;
    s.proc = s.comm !== 'ks-engine' ? (s.comm === 'ks-serve' ? 'host' : s.comm) : engine.has(parent.get(s.pid)) ? 'page' : 'factory';
    s.names = s.stack.flatMap(f => {
      const inner = f[3] && expand.get(f[2])?.get(f[3]);
      if (inner) return inner.map((n, i) => [n, i < inner.length - 1]);
      if (f[1].includes('+0x')) return [[symbol(f).replace(/\+0x[0-9a-f]+$/, '')]];
      return [[jitName(s.pid, f[0], s.time) ?? `[${basename(f[2])}]`]];
    }).reverse();
    s.inline = s.names.map(n => n[1]);
    s.names = s.names.map(n => n[0]);
    delete s.stack;
  }
  return { samples, cut, files };
}

export function report(dir, opt) {
  dir = resolve(dir);
  const meta = JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8'));
  const namesFile = join(meta.build, '../../names/names.json');
  const source = existsSync(namesFile) ? JSON.parse(readFileSync(namesFile, 'utf8')) : {};
  const { samples: every, cut, files } = load(dir, meta);
  for (const [name, at] of files) {
    if (source[name]) continue;
    const line = at.endsWith(":") ? ":" : at.slice(at.lastIndexOf(':'));
    const file = at.slice(0, -line.length);
    if (/es_jit\.c$/.test(file)) source[name] = 'src/native/es_jit.c';
    else if (/src\/native\//.test(file)) source[name] = file.slice(file.indexOf('src/native/')) + line;
    else if (/(runtime|unit-\w+)\.c$/.test(file)) source[name] = 'Goose runtime';
  }
  const roots = new Set(['_start', '__libc_start_main@@GLIBC_2.34', '__libc_start_call_main', 'main']);
  for (const s of every) {
    while (s.names.length > 1 && roots.has(s.names[0])) { s.names.shift(); s.inline.shift(); }
    if (!opt.inlines) s.names = s.names.filter((n, i) => !(s.inline[i] && /^g_/.test(n)));
  }
  const spans = meta.phases.filter(p => !opt.phase || p.name === opt.phase);
  const phaseOf = s => meta.phases.find(p => s.time >= p.start && s.time <= p.end)?.name ?? 'other';
  const ms = 1000 / meta.freq;

  const matrix = {};
  for (const s of every) { const p = phaseOf(s); ((matrix[p] ??= {})[s.proc] ??= 0); matrix[p][s.proc]++; }
  const procs = [...new Set(every.map(s => s.proc))].filter(p => !opt.phase || p).sort();
  console.log(`\nCPU time in ms by phase and process, all runs together (${every.length} samples at ${meta.freq} Hz):`);
  console.log('  ' + 'phase'.padEnd(12) + procs.map(p => p.slice(0, 10).padStart(11)).join(''));
  for (const [p, row] of Object.entries(matrix)) console.log('  ' + p.padEnd(12) + procs.map(q => ((row[q] ?? 0) * ms).toFixed(0).padStart(11)).join(''));
  if (cut) console.log(`  ${cut} stacks reached the kernel's limit of 127 frames. Their outermost callers are missing, so totals of those are too low.`);

  const samples = every.filter(s => (opt.proc === 'all' ? /^(page|factory|host)$/.test(s.proc) : s.proc === opt.proc) &&
    (!opt.phase || spans.some(p => s.time >= p.start && s.time <= p.end)));
  const folded = new Map(), self = new Map(), total = new Map(), area = new Map();
  const add = (map, key, n = 1) => map.set(key, (map.get(key) ?? 0) + n);
  const nice = n => n.replace(/^((?:es|ks)_[a-z0-9_]*?|[a-z0-9]+(?:_[a-z0-9]+)*?)__/, (all, module) => /\.goose:/.test(source[n]) || n.startsWith('extern__') ? module + '.' : all);
  const place = n => source[n] ?? (/^js(lib)?:/.test(n) ? 'JIT code' : '');
  for (const s of samples) {
    const leaf = s.names.at(-1) ?? '[no stack]';
    add(folded, [s.proc, ...s.names.map(nice)].join(';'));
    add(self, leaf);
    add(area, (source[leaf] || (/^j(it|s|slib):/.test(leaf) ? 'JIT code' : 'Libraries and assembly')).split(':')[0]);
    for (const n of new Set(s.names)) add(total, n);
  }
  writeFileSync(join(dir, 'folded.txt'), [...folded].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}\n`).join(''));

  const all = samples.length || 1, top = Number(opt.top);
  const row = (n, count, other) => `  ${(100 * count / all).toFixed(1).padStart(5)}% ${(count * ms).toFixed(0).padStart(7)} ${((other ?? 0) * ms).toFixed(0).padStart(7)}  ${nice(n).padEnd(44)} ${place(n)}`;
  const sorted = map => [...map].sort((a, b) => b[1] - a[1]).slice(0, top);
  console.log(`\nSelected: phase ${opt.phase ?? 'all'}, process ${opt.proc}: ${(samples.length * ms).toFixed(0)} ms of CPU time`);
  if (opt.callers) {
    const callers = new Map(), callees = new Map(), re = new RegExp(opt.callers);
    let hits = 0;
    for (const s of samples) {
      const i = s.names.findLastIndex(n => re.test(nice(n)));
      if (i < 0) continue;
      hits++;
      add(callers, s.names.slice(Math.max(0, i - 4), i + 1).map(nice).reverse().join(' < '));
      add(callees, s.names.slice(i, i + 5).map(nice).join(' > '));
    }
    console.log(`\n${opt.callers} is on the stack for ${(hits * ms).toFixed(0)} ms (${(100 * hits / all).toFixed(1)}%). Innermost match, callers:`);
    for (const [k, n] of sorted(callers)) console.log(`  ${(n * ms).toFixed(0).padStart(7)} ms  ${k}`);
    console.log('\nWhat it calls:');
    for (const [k, n] of sorted(callees)) console.log(`  ${(n * ms).toFixed(0).padStart(7)} ms  ${k}`);
    return;
  }
  console.log('\nBy source file, self time:');
  for (const [k, n] of [...area].sort((a, b) => b[1] - a[1]).slice(0, 12)) console.log(`  ${(100 * n / all).toFixed(1).padStart(5)}% ${(n * ms).toFixed(0).padStart(7)} ms  ${k}`);
  console.log('\nBy self time (share, self ms, total ms):');
  for (const [k, n] of sorted(self)) console.log(row(k, n, total.get(k)));
  console.log('\nBy total time (share, total ms, self ms):');
  for (const [k, n] of sorted(total)) console.log(row(k, n, self.get(k)));
  console.log(`\nFolded stacks: ${join(dir, 'folded.txt')} (opens in speedscope.app or flamegraph.pl)`);
}

if (import.meta.filename === resolve(process.argv[1])) {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: reportOptions });
  if (positionals.length !== 1) { console.error('Pass the directory of one recorded run'); process.exit(2); }
  report(positionals[0], values);
}
