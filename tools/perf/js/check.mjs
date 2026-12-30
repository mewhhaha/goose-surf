#!/usr/bin/env node
// Profiles the pages of known cost and compares what comes back with what they
// did. Takes about 20 s. Any argument is given to jsprof.mjs, e.g. --out DIR.
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const here = fileURLToPath(new URL('.', import.meta.url)), dir = mkdtempSync(join(tmpdir(), 'jsprof-check-'));
let bad = 0;
const say = (ok, what, known, got) => { if (!ok) bad++; console.log(`${ok ? 'ok  ' : 'BAD '} ${what.padEnd(62)} ${String(known).padStart(10)} ${String(got).padStart(10)}`); };
async function profile(page, ...options) {
  const file = join(dir, page + options.length + '.json');
  await promisify(execFile)(process.execPath, [join(here, 'jsprof.mjs'), join(here, 'fixtures', page), '--json', file, ...options, ...process.argv.slice(2)], {maxBuffer: 1e8});
  const {processes, answer} = JSON.parse(readFileSync(file, 'utf8'));
  const find = (what, name) => {
    const all = processes.filter(p => !what || p.what === what).flatMap(p => p.functions.filter(f => f.name === name));
    return {total: all.reduce((n, f) => n + f.total, 0) / 1e6, calls: all.reduce((n, f) => n + f.calls, 0), fromJs: all.reduce((n, f) => n + f.fromJs, 0), lines: all.flatMap(f => f.lines ?? [])};
  };
  return {
    processes, answer: answer && answer[0] === '{' ? JSON.parse(answer) : answer, find,
    // Within 5%, and 0.5 ms for a function's first samples and what preempts it.
    time(what, name, known) { const {total} = find(what, name); say(Math.abs(total - known) <= known * 0.05 + 0.5, `${page} ${what ?? ''} ${name}, ms`, known.toFixed(1), total.toFixed(1)); },
    calls(what, name, known, key = 'calls') { const n = find(what, name)[key]; say(n === known, `${page} ${what ?? ''} ${name}, ${key}`, known, n); },
  };
}
try {
  console.log(`${''.padEnd(67)} ${'known'.padStart(10)} ${'printed'.padStart(10)}`);
  const slow = await profile('slow-page.html');
  slow.time('Page', 'deliberatelySlow', 40); slow.time('Page', 'lessSlow', 10); slow.calls('Page', 'thrower', 2000);
  (await profile('slow-page.html', '--no-inline')).calls('Page', 'called', 12345);

  const w = await profile('workers.html', '--eval', 'window.ready');
  w.time('Worker', 'dedicatedWork', 60); w.time('Shared worker', 'sharedWork', 20); w.time('Service worker', 'serviceWork', 25);
  w.calls('Worker', 'dedicatedWork', 2); w.calls('Shared worker', 'hear', 1); w.calls('Service worker', 'hear', 1);
  // The page timed its own postMessage calls. Only this and the few others are in the ms to send.
  const sent = w.processes.find(p => p.what === 'Page').copy.out / 1e6;
  say(Math.abs(sent - w.answer.sending) <= w.answer.sending * 0.05 + 0.5, 'workers.html Page ms to send messages', w.answer.sending.toFixed(1), sent.toFixed(1));
  // 42 messages to the worker, one to each of the others, and the port of the shared one
  w.calls('Page', 'serialize', 45); w.calls('Page', 'deserialize', 44); w.calls('Worker', 'serialize', 42); w.calls('Worker', 'deserialize', 42);

  (await profile('workers.html', '--no-inline', '--eval', 'window.ready')).calls('Worker', 'hear', 42);

  const f = await profile('frames.html', '--eval', 'window.ready');
  f.time('Page', 'parentWork', 20); f.time('Page', 'sameSiteWork', 15); f.time('Frame', 'otherSiteWork', 35);
  const urls = f.processes.filter(p => p.what === 'Frame').map(p => p.url.replace(/^http:\/\/localhost:\d+\//, '')).join();
  say(urls === 'frames.html?other', 'frames.html URL of the frame of another site', '?other', urls.replace('frames.html', ''));

  const m = await profile('wasm.html', '--eval', 'window.ready'), known = m.answer;
  m.time(null, 'work', 30); m.time(null, 'sum_of_squares', known.sum.ms);
  m.calls(null, 'sum_of_squares', 501, 'fromJs'); m.calls(null, 'fib', 21891 + 1973); m.calls(null, 'add', 100000);
  m.calls(null, 'env.note', 1000); m.calls(null, 'env.now', known.work.result + 1);

  const read = m.processes[0].functions.find(f => f.name === '(compile wasm module 1)')?.compileNs / 1e6;
  say(Math.abs(read - known.read.ms) <= known.read.ms * 0.05 + 0.5, 'wasm.html reading a module of 4000 functions, ms', known.read.ms.toFixed(1), read.toFixed(1));

  const l = await profile('lines.html', '--lines'), three = l.find('Page', 'threeCalls').lines;
  for (const [line, ms] of [[7, 10], [8, 30], [9, 20]]) { const got = (three.find(x => x.line === line)?.total ?? 0) / 1e6; say(Math.abs(got - ms) <= ms * 0.05 + 0.5, `lines.html line ${line}, ms`, ms.toFixed(1), got.toFixed(1)); }
} finally { rmSync(dir, {recursive: true, force: true}); }
console.log(bad ? `${bad} of these are wrong.` : 'All as known.');
process.exitCode = bad ? 1 : 0;
