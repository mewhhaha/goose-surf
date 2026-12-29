// Turn a recorded profile into tables and folded stacks.
//   node tools/perf/native/report.mjs RUN_DIR [--phase eval] [--proc page|factory|host|all] [--callers NAME] [--top 40]
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { read } from './perfdata.mjs';

export const reportOptions = {
  phase: { type: 'string' },                   // only samples taken during this phase
  proc: { type: 'string', default: 'all' },    // page, factory, host or all
  callers: { type: 'string' },                 // show who calls the functions that match, and what they call
  top: { type: 'string', default: '25' },
  kernel: { type: 'boolean' },                 // sample the kernel too (when recording)
};

function load(dir, meta) {
  const samples = [], binaries = {};
  for (const name of ['ks-engine', 'ks-serve'])
    binaries[name] = { file: join(meta.build, name), functions: JSON.parse(readFileSync(join(meta.build, '../../names', name + '.json'), 'utf8')) };
  const { cut, lost, parent, comm } = read(join(dir, 'perf.data'), binaries, s => samples.push(s));
  for (const s of samples)
    s.proc = s.comm !== 'ks-engine' ? (s.comm === 'ks-serve' ? 'host' : s.comm) : comm.get(parent.get(s.pid)) === 'ks-engine' ? 'page' : 'factory';
  const source = {};
  for (const b of Object.values(binaries)) for (const [, name, place] of b.functions) if (place) source[name] = place;
  return { samples, cut, lost, source };
}

export function report(dir, opt) {
  dir = resolve(dir);
  const meta = JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8'));
  const { samples: every, cut, lost, source } = load(dir, meta);
  const spans = meta.phases.filter(p => !opt.phase || p.name === opt.phase);
  const phaseOf = s => meta.phases.find(p => s.time >= p.start && s.time <= p.end)?.name ?? 'other';
  const ms = 1000 / meta.freq;

  const matrix = {};
  for (const s of every) { const p = phaseOf(s); ((matrix[p] ??= {})[s.proc] ??= 0); matrix[p][s.proc]++; }
  const procs = [...new Set(every.map(s => s.proc))].filter(p => !opt.phase || p).sort();
  console.log(`\nCPU time in ms by phase and process, all runs together (${every.length} samples at ${meta.freq} Hz):`);
  console.log('  ' + 'phase'.padEnd(12) + procs.map(p => p.slice(0, 10).padStart(11)).join(''));
  for (const [p, row] of Object.entries(matrix)) console.log('  ' + p.padEnd(12) + procs.map(q => ((row[q] ?? 0) * ms).toFixed(0).padStart(11)).join(''));
  if (cut) console.log(`  ${cut} stacks do not reach main. Their outermost callers are missing, so totals of those are too low. A larger --stack may help.`);
  if (lost) console.log(`  perf lost ${lost} records.`);

  const samples = every.filter(s => (opt.proc === 'all' ? /^(page|factory|host)$/.test(s.proc) : s.proc === opt.proc) &&
    (!opt.phase || spans.some(p => s.time >= p.start && s.time <= p.end)));
  const folded = new Map(), self = new Map(), total = new Map(), area = new Map();
  const add = (map, key, n = 1) => map.set(key, (map.get(key) ?? 0) + n);
  const nice = n => n;
  const place = n => source[n] ?? '';
  for (const s of samples) {
    const leaf = s.names.at(-1) ?? '[no stack]';
    add(folded, [s.proc, ...s.names.map(nice)].join(';'));
    add(self, leaf);
    add(area, (source[leaf] || 'runtime').split(':')[0]);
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
