#!/usr/bin/env node
// Where the wall time goes outside the page engine. See README.md here.
import { execFileSync } from 'node:child_process';
import { closeSync, existsSync, ftruncateSync, mkdtempSync, openSync, readFileSync, readSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { run, scenarios, serve, startServer } from './scenarios.mjs';

const REC = 128, HEAD = 4096, CAP = 1 << 21;
const OPS = ['', 'poll', 'read', 'write', 'connect', 'accept', 'close', 'fork', 'exec', 'dlopen', 'start', 'copy to stdout', 'module', 'sample', 'tls'];
const ms = ns => ns / 1e6;
const f = (x, d = 3) => x.toFixed(d);
const sum = a => a.reduce((x, y) => x + y, 0);
const quantile = (a, q) => { const b = [...a].sort((x, y) => x - y); return b.length ? b[Math.min(b.length - 1, Math.floor(q * b.length))] : NaN; };
const median = a => { const b = [...a].sort((x, y) => x - y), m = b.length >> 1; return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2; };
const table = rows => {
  const w = rows[0].map((_, i) => Math.max(...rows.map(r => String(r[i]).length)));
  return rows.map(r => '  ' + r.map((v, i) => i ? String(v).padStart(w[i]) : String(v).padEnd(w[i])).join('  ')).join('\n');
};

// ------------------------------------------------------------------- recording
function recorder(copies, sample, plant) {
  const dir = mkdtempSync(join(tmpdir(), 'kstrace-')), lib = join(dir, 'trace.so');
  execFileSync(process.env.CC ?? 'cc', ['-O2', '-fPIC', '-shared', ...(copies ? ['-DCOPIES', '-fno-builtin'] : []),
    fileURLToPath(new URL('./trace.c', import.meta.url)), '-o', lib, '-ldl'], { stdio: 'inherit' });
  // Shared memory, so that recording never waits for a disk. The file is sparse.
  const ring = join(existsSync('/dev/shm') ? '/dev/shm' : dir, `kstrace-${process.pid}`);
  const fd = openSync(ring, 'w+'), head = Buffer.alloc(16);
  ftruncateSync(fd, HEAD + CAP * REC);
  head.writeBigUInt64LE(BigInt(CAP), 8);
  writeSync(fd, head, 0, 16, 0);
  const recorder = { env: { LD_PRELOAD: lib, KSTRACE_FILE: ring, ...(sample ? { KSTRACE_SAMPLE_US: String(sample) } : {}),
    ...(plant.tls ? { KSTRACE_PLANT_TLS: String(plant.tls * 1000) } : {}), ...(plant.host ? { KSTRACE_PLANT_HOST: String(plant.host * 1000) } : {}) },
    read() {
      readSync(fd, head, 0, 16, 0);
      const total = Number(head.readBigUInt64LE(0)), n = Math.min(total, CAP);
      if (total > CAP) console.error(`Warning: ${total - CAP} records did not fit; the end of the run is missing`);
      const b = Buffer.alloc(n * REC);
      readSync(fd, b, 0, b.length, HEAD);
      const recs = [];
      for (let i = 0; i < n; i++) {
        const at = i * REC, op = b.readUInt16LE(at + 52);
        if (!op) continue;
        const u64 = k => b.readUInt32LE(at + k + 4) * 2 ** 32 + b.readUInt32LE(at + k);
        const r = { t0: u64(0), t1: u64(8), cpu: u64(16), ret: Number(b.readBigInt64LE(at + 24)), copied: u64(32),
          pid: b.readInt32LE(at + 40), fd: b.readInt32LE(at + 44), arg: b.readInt32LE(at + 48), op: OPS[op],
          data: b.subarray(at + 56, at + 56 + b.readUInt16LE(at + 54)) };
        if (!r.t1) r.t1 = Infinity;
        recs.push(r);
      }
      return recs.sort((x, y) => x.t0 - y.t0);
    },
    remove() { process.off('exit', recorder.remove); closeSync(fd); rmSync(ring, { force: true }); rmSync(dir, { recursive: true, force: true }); } };
  process.on('exit', recorder.remove);
  return recorder;
}
const schedstat = pid => readFileSync(`/proc/${pid}/schedstat`, 'utf8').split(' ').map(Number);
const around = pid => { const a = schedstat(pid); return () => { const b = schedstat(pid); return { cpu: b[0] - a[0], delay: b[1] - a[1] }; }; };

// --------------------------------------------------------------------- analysis
// What a message is, from its first bytes.
function unframe(d) { // a masked WebSocket frame from the client
  if (d.length < 2 || !(d[1] & 128)) return null;
  const n = d[1] & 127, at = n === 126 ? 4 : n === 127 ? 10 : 2;
  const out = Buffer.from(d.subarray(at + 4));
  for (let i = 0; i < out.length; i++) out[i] ^= d[at + (i & 3)];
  return out.toString('latin1');
}
const cdpName = text => /"method":"([\w.]+)/.exec(text)?.[1];
// What only a service worker tells the host.
const isService = r => r.op === 'write' && r.data.toString('latin1').startsWith('{"post":"service",');
function lineName(text) { // a line between host and page
  const t = /^\{"t":"(\w+)"/.exec(text)?.[1];
  if (t) return t === 'cdp' ? 'cdp ' + (cdpName(text) ?? '?') : t;
  if (/^\{"id":\d+,"(result|error)"/.test(text)) return 'reply';
  if (/^\{"event":/.test(text)) return 'event ' + /"event":"([\w.]+)/.exec(text)?.[1];
  return /^\{"(\w+)"/.exec(text)?.[1] ?? 'more data';
}

// A page process, or one that runs a service worker.
const roleOf = p => p.service ? 'service worker' : p.role;
function processes(recs, pipe) {
  const procs = new Map();
  for (const r of recs) {
    let p = procs.get(r.pid);
    if (!p) procs.set(r.pid, p = { pid: r.pid, recs: [], role: 'other', start: r.t0, end: Infinity, tls: [] });
    // Samples and modules are kept apart: they are not calls.
    if (r.op === 'sample') { (p.samples ??= []).push(r); continue; }
    if (r.op === 'module') { (p.modules ??= []).push({ at: r.ret, end: r.cpu, name: r.data.toString() || 'program' }); continue; }
    if (r.op === 'tls') { r.name = r.data.toString(); r.thread = r.fd; p.tls.push(r); continue; }
    p.recs.push(r);
    if (r.op === 'start' && !r.arg) p.role = r.data.toString() === 'ks-serve' ? 'host' : r.data.toString() === 'ks-engine' ? 'factory' : 'other';
    if (r.op === 'start' && r.arg) p.parent = r.ret;
  }
  // The factory also forks graphics and media helpers. Pages say who they are.
  let count = 0;
  for (const p of procs.values()) {
    if (p.role !== 'other' || !p.parent) continue;
    if (p.recs.some(r => r.op === 'write' && r.data.subarray(0, 7).toString() === '{"pid":')) { p.role = 'page'; p.n = ++count; p.service = p.recs.some(isService); }
    else if (procs.get(p.parent)?.role === 'factory') p.role = 'helper';
  }
  for (const host of procs.values()) {
    if (host.role !== 'host') continue;
    // Over --remote-debugging-pipe the client is descriptors 3 and 4.
    const fds = new Map(pipe ? [[3, { kind: 'client', pipe }], [4, { kind: 'client', pipe }]] : []);
    for (const r of host.recs) {
      if (r.op === 'connect') fds.set(r.fd, r.arg ? { kind: 'net' } : { kind: 'page' });
      else if (r.op === 'accept' && r.ret >= 0) fds.set(r.ret, { kind: 'client' });
      const to = fds.get(r.fd);
      if (!to || !['read', 'write', 'close', 'connect'].includes(r.op)) continue;
      r.to = to;
      if (to.kind === 'page' && !to.pid && r.op === 'read') {
        to.pid = Number(/^\{"pid":(\d+)/.exec(r.data.toString('latin1'))?.[1] ?? 0);
        r.name = 'pid';
        to.service = procs.get(to.pid)?.service;
      }
      if (r.op === 'close') {
        const page = procs.get(to.pid);
        if (page) page.end = Math.min(page.end, r.t1);
        fds.delete(r.fd);
      }
    }
  }
  // Waits: poll everywhere, and a page's read of its input.
  for (const p of procs.values()) {
    p.waits = [];
    let bytes = 0;
    for (const r of p.recs) {
      if (r.op === 'poll' || (p.role === 'page' && r.op === 'read' && r.fd === 0)) {
        const w = { t0: r.t0, t1: r.t1, r, cpu: r.cpu };
        p.waits.push(w);
      }
      if (r.op === 'write' && r.ret > 0) bytes += r.ret;
    }
    // The work after each wait lasts until the next one.
    for (let i = 0; i < p.waits.length; i++) {
      const w = p.waits[i], next = p.waits[i + 1];
      w.until = next ? next.t0 : p.end === Infinity ? p.recs.at(-1).t1 : p.end;
      w.work = next ? next.cpu - w.cpu : 0;
      w.copied = next ? next.r.copied - w.r.copied : 0;
    }
    // What woke it and what it did then.
    let k = 0;
    for (const w of p.waits) {
      while (k < p.recs.length && p.recs[k].t0 < w.t0) k++;
      w.does = [];
      for (let j = k + (p.recs[k] === w.r ? 1 : 0); j < p.recs.length && p.recs[j].t0 < w.until; j++) w.does.push(p.recs[j]);
      w.why = trigger(p, w);
    }
  }
  return procs;
}
function trigger(p, w) {
  if (p.role === 'page') {
    if (w.r.ret <= 0) return 'end';
    return lineName(w.r.data.toString('latin1'));
  }
  // GIO runs handshakes in a thread, which then wakes the main one.
  if (p.tls.some(r => r.thread && r.name === 'handshake' && r.t1 > w.t0 && r.t1 <= w.t1)) return 'TLS: handshake done';
  if (w.r.ret === 0) return 'timer';
  if (p.role === 'factory') return w.does.some(r => r.op === 'fork') ? 'fork a page' : 'other';
  const first = w.does.find(r => (r.op === 'read' && r.ret !== -1) || r.op === 'accept' || (r.op === 'write' && r.to?.kind === 'net'));
  if (!first) return 'nothing to read';
  if (first.op === 'accept') return 'client connects';
  if (first.op === 'write') return 'net: connected';
  if (first.to?.pipe) return 'client: ' + (cdpName(first.data.toString('latin1')) ?? 'more data');
  if (first.to?.kind === 'client') { const t = unframe(first.data); return 'client: ' + (t?.startsWith('{') ? cdpName(t) ?? '?' : first.data.subarray(0, 4).toString() === 'GET ' ? 'HTTP' : 'more data'); }
  if (!first.to) return 'net: own event'; // GIO writes to an event descriptor and polls it
  if (first.to?.kind === 'page') return (first.to.service ? 'service worker: ' : 'page: ') + (first.name ?? (first.ret ? lineName(first.data.toString('latin1')) : 'end'));
  // TLS records start with their type and version.
  if (first.data[1] === 3 && first.data[0] >= 20 && first.data[0] <= 23) return 'net: TLS ' + ['', 'alert', 'handshake', 'data'][first.data[0] - 20];
  return 'net: ' + (first.data.subarray(0, 5).toString() === 'HTTP/' ? 'response head' : 'data');
}

const clip = (a, b, w) => Math.max(0, Math.min(b, w.t1) - Math.max(a, w.t0));
// The time a TLS call worked: all of it except the polls inside, in its thread.
function tlsWork(p) {
  if (p.tlsWork) return p.tlsWork;
  const waits = p.tls.filter(r => r.name === 'wait'), work = p.tlsWork = [];
  for (const r of p.tls) {
    if (r.name === 'wait') continue;
    let at = r.t0; r.waited = 0;
    for (const w of waits) if (w.thread === r.thread && w.t0 >= r.t0 && w.t1 <= r.t1) { work.push([at, w.t0]); at = w.t1; r.waited += w.t1 - w.t0; }
    work.push([at, r.t1]);
  }
  return work;
}
// Splits a window so that each instant is counted once. The names say who was
// working or, when nobody was, what the next process to wake had waited for.
// TLS and then the service worker come first: they get all their time, also
// what another process worked through.
const PARTS = ['host', 'TLS', 'engine', 'service worker', 'host and engine', 'factory', 'host timer', 'handshake wait', 'wakeup', 'server', 'network', 'client', 'unexplained'];
function split(window, procs, result) {
  const marks = [], wakes = [];
  const add = (a, b, who) => { a = Math.max(a, window.t0); b = Math.min(b, window.t1); if (b > a) marks.push([a, who, 1], [b, who, -1]); };
  for (const p of procs.values()) {
    if (p.start > window.t1 || p.end < window.t0 || !['host', 'page', 'factory'].includes(p.role)) continue;
    const who = p.service ? 'worker' : p.role === 'page' ? 'engine' : p.role;
    for (const [a, b] of tlsWork(p)) add(a, b, 'tls');
    for (const r of p.tls) if (r.name === 'wait') add(r.t0, r.t1, 'handshake');
    add(p.start, p.waits[0]?.t0 ?? p.end, p.role === 'factory' ? 'factory' : who);
    for (const w of p.waits) {
      if (w.until < window.t0 || w.t1 > window.t1) continue;
      if (p.role === 'factory' && w.why === 'timer') continue; // its 100 ms memory check
      add(w.t1, w.until, who);
      if (w.t1 >= window.t0) wakes.push({ t: w.t1, p, w });
    }
  }
  marks.sort((a, b) => a[0] - b[0]);
  wakes.sort((a, b) => a.t - b.t);
  const out = Object.fromEntries(PARTS.map(k => [k, 0])), busy = { host: 0, engine: 0, factory: 0, tls: 0, worker: 0, handshake: 0 };
  let at = window.t0, wake = 0;
  const gap = (a, b) => {
    while (wake < wakes.length && wakes[wake].t < b) wake++;
    const next = wakes[wake];
    if (b >= window.t1 || !next) { out.client += b - a; return; }
    const { p, w } = next;
    if (p.role === 'host' && w.why === 'timer') { out['host timer'] += b - a; return; }
    if (p.role === 'host' && w.why.startsWith('client')) {
      // The client had to send first. What follows is the way to the host.
      const sent = lastBefore(result.sends, b), s = sent > a ? sent : a;
      out.client += s - a; out.wakeup += b - s;
      return;
    }
    // Before a handshake its thread starts, after it the main one wakes.
    if (p.role === 'host' && (w.why.startsWith('net') || w.why === 'nothing to read')) {
      let served = 0, from = a;
      for (const [s, e] of result.log) { if (e <= from || s >= b) continue; const x = Math.max(s, from), y = Math.min(e || b, b); if (y > x) { served += y - x; from = y; } }
      out.server += served; out.network += b - a - served;
      return;
    }
    if (w.why === 'end') { out.unexplained += b - a; return; }
    out.wakeup += b - a;
  };
  for (const [t, who, d] of [...marks, [window.t1, null, 0]]) {
    if (t > at) {
      const { host, engine, factory, tls, worker, handshake } = busy;
      if (tls) out.TLS += t - at;
      else if (worker) out['service worker'] += t - at;
      else if (host && engine) out['host and engine'] += t - at;
      else if (host) out.host += t - at;
      else if (engine) out.engine += t - at;
      else if (factory) out.factory += t - at;
      else if (handshake) out['handshake wait'] += t - at;
      else gap(at, t);
      at = t;
    }
    if (who) busy[who] += d;
  }
  return out;
}
function lastBefore(sorted, t) {
  let lo = 0, hi = sorted.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (sorted[m] <= t) lo = m + 1; else hi = m; }
  return sorted[lo - 1] ?? -Infinity;
}

function analyse(result, recs) {
  const procs = processes(recs, result.pipe), ops = result.ops, count = ops.length;
  result.log.sort((a, b) => a[0] - b[0]);
  result.handshakes = result.log.filter(e => e[2] === 'tls handshake');
  result.log = result.log.filter(e => e[2] !== 'tls handshake');
  const parts = Object.fromEntries(PARTS.map(k => [k, 0]));
  for (const op of ops) { op.split = split(op, procs, result); for (const k of PARTS) parts[k] += op.split[k]; }
  const inside = t => ops.some(o => t >= o.t0 && t < o.t1);
  const roles = {}, triggers = {}, syscalls = {}, tls = {}, hops = {}, timers = [], loads = {};
  let coveredBusy = 0;
  for (const p of procs.values()) {
    if (p.role === 'other') continue;
    const role = roleOf(p), row = roles[role] ??= { pids: 0, busy: 0, cpu: 0, timer: 0, event: 0, wakes: 0, reads: 0, in: 0, writes: 0, out: 0, copied: 0 };
    let seen = false;
    for (const o of ops) {
      if (p.start > o.t1 || p.end < o.t0) continue;
      seen = true;
      const first = p.waits[0], began = p.recs.find(r => r.op === 'start');
      row.busy += clip(p.start, first?.t0 ?? p.end, o);
      if (first && began && first.t0 > p.start) {
        // exec starts the CPU clock of a program over in the same process
        const own = p.recs.findLast(r => r.op === 'start' && r.t0 <= first.t0);
        row.cpu += (first.cpu - (own.arg ? own.cpu : 0)) * clip(p.start, first.t0, o) / (first.t0 - p.start);
      }
      for (const w of p.waits) {
        if (w.until < o.t0 || w.t0 > o.t1) continue;
        const b = clip(w.t1, w.until, o);
        row.busy += b;
        row[w.why === 'timer' ? 'timer' : 'event'] += clip(w.t0, Math.min(w.t1, p.end), o);
        if (w.t1 >= o.t0 && w.t1 < o.t1) {
          const whole = w.until - w.t1, share = whole > 0 ? b / whole : 0;
          row.cpu += w.work * share; row.copied += w.copied; row.wakes++;
          const t = (triggers[role] ??= {})[w.why] ??= { n: 0, busy: 0, max: 0, copied: 0 };
          t.n++; t.busy += b; t.max = Math.max(t.max, b); t.copied += w.copied;
          if (p.role === 'host' && w.why === 'timer') timers.push({ asked: w.r.arg * 1e6, slept: w.t1 - w.t0 });
        } else row.cpu += w.work * (w.until > w.t1 ? b / (w.until - w.t1) : 0);
      }
    }
    if (seen) row.pids++;
    for (const r of p.recs) {
      if (r.op === 'poll' || r.op === 'start' || !inside(r.t0)) continue;
      if (r.op === 'dlopen') { const l = loads[r.data.toString()] ??= { n: 0, t: 0 }; l.n++; l.t += r.t1 - r.t0; }
      if (p.role === 'page' && r.op === 'read' && r.fd === 0) { if (r.ret > 0) { row.reads++; row.in += r.ret; } continue; }
      const to = r.to?.kind ?? (p.role === 'page' && r.fd === 1 ? 'host' : 'file');
      const s = syscalls[`${role} ${r.op}${['read', 'write', 'connect', 'close'].includes(r.op) ? ' ' + to : ''}`] ??= { n: 0, t: 0, bytes: 0, full: 0 };
      s.n++; if (r.t1 < Infinity) s.t += r.t1 - r.t0;
      if (r.op === 'read' && r.ret > 0) { s.bytes += r.ret; row.reads++; row.in += r.ret; }
      if (r.op === 'write') { if (r.ret > 0) s.bytes += r.ret; else s.full++; row.writes++; row.out += Math.max(0, r.ret); }
    }
  }
  for (const p of procs.values()) {
    tlsWork(p);
    for (const r of p.tls) {
      if (r.name === 'wait' || !inside(r.t0)) continue;
      const t = tls[r.name + (r.thread ? ' (helper thread)' : '')] ??= { n: 0, t: 0, cpu: 0, waited: 0, resumed: 0 };
      t.n++; t.t += r.t1 - r.t0; t.cpu += r.cpu; t.waited += r.waited; t.resumed += r.arg;
    }
  }
  // From one process's write until the other, which was waiting, runs.
  const hop = (key, from, w) => { if (from > w.t0 && from < w.t1 && inside(from)) (hops[key] ??= []).push(w.t1 - from); };
  for (const p of procs.values()) {
    if (p.role === 'page') {
      const writes = [];
      for (const h of procs.values()) if (h.role === 'host') for (const r of h.recs) if (r.op === 'write' && r.to?.pid === p.pid) writes.push(r.t0);
      for (const w of p.waits) { const s = lastBefore(writes, w.t1); if (w.t1 < Infinity) hop('host to ' + roleOf(p), s, w); }
    }
    if (p.role === 'host') for (const w of p.waits) {
      if (w.why.startsWith('client: ')) hop('client to host', lastBefore(result.sends, w.t1), w);
      if (/^(page|service worker): /.test(w.why)) {
        const r = w.does.find(r => r.op === 'read' && r.to?.kind === 'page'), page = procs.get(r?.to.pid);
        if (page) { page.wrote ??= page.recs.filter(r => r.op === 'write' && r.fd === 1).map(r => r.t0); hop(roleOf(page) + ' to host', lastBefore(page.wrote, w.t1), w); }
      }
    }
  }
  const total = sum(ops.map(o => o.t1 - o.t0));
  const host = roles.host;
  const kernel = ops.every(o => o.sched) && { cpu: sum(ops.map(o => o.sched.cpu)), delay: sum(ops.map(o => o.sched.delay)) };
  const phases = {};
  for (const o of ops) for (const [label, a, b] of o.phases) (phases[label] ??= []).push({ t0: a, t1: b, split: split({ t0: a, t1: b }, procs, result) });
  return { procs, count, total, parts, roles, triggers, syscalls, tls, inside, hops, timers, loads, phases, host, kernel, coveredBusy };
}

// Samples by function. The program needs its symbols: see build-symbols.sh.
function symbols(path) {
  let text = '';
  try { text = execFileSync('nm', ['-C', '--defined-only', path], { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }); } catch {}
  const names = new Map(existsSync(path + '.names') ? readFileSync(path + '.names', 'utf8').split('\n').map(l => [l.slice(0, l.indexOf(' ')), l.slice(l.indexOf(' ') + 1)]) : []);
  const list = text.split('\n').map(l => /^([0-9a-f]+) [tTwW] (.*)$/.exec(l)).filter(Boolean).map(m => [parseInt(m[1], 16), names.get(m[2]) ?? m[2]]).sort((a, b) => a[0] - b[0]);
  const at = list.map(x => x[0]);
  return offset => { const v = lastBefore(at, offset); return v < 0 ? null : list[at.lastIndexOf(v)][1]; };
}
function hot(a, result) {
  const dir = dirname(process.env.KS_HOST ?? fileURLToPath(new URL('../../../out/ks-serve', import.meta.url)));
  const names = { host: symbols(join(dir, 'ks-serve')), engine: symbols(join(dir, 'ks-engine')) };
  names.host.known = names.host(1e9); names.engine.known = names.engine(1e9);
  for (const role of ['host', 'factory', 'page', 'service worker']) {
    const counts = new Map(); let total = 0;
    const lookup = role === 'host' ? names.host : names.engine;
    for (const p of a.procs.values()) {
      if (roleOf(p) !== role) continue;
      // Pages are forks of the factory and have its modules.
      const modules = p.modules ?? a.procs.get(p.parent)?.modules ?? [];
      const place = pc => {
        const m = modules.find(m => pc >= m.at && pc < m.end);
        if (!m) return null;
        return m.name === 'program' ? lookup(pc - m.at) ?? 'program (no symbols)' : m.name;
      };
      for (const s of p.samples ?? []) {
        if (!result.ops.some(o => s.t0 >= o.t0 && s.t0 < o.t1)) continue;
        const pc = place(s.ret), caller = pc?.includes('.so') ? place(s.cpu) : null;
        const key = (pc ?? 'compiled JavaScript or kernel page') + (caller && !caller.includes('.so') ? ` from ${caller}` : '');
        counts.set(key, (counts.get(key) ?? 0) + 1); total++;
      }
    }
    if (!total) continue;
    console.log(`\n${role}: CPU samples by function (${total} samples, one per ${f(a.roles[role].cpu / total / 1e6, 1)} ms of CPU time${lookup.known ? '' : '; build with build-symbols.sh for names'})`);
    console.log(table([['', 'samples', '%'], ...[...counts].sort((x, y) => y[1] - x[1]).slice(0, 15).map(([k, n]) => [k, n, f(100 * n / total, 1)])]));
  }
}

// --------------------------------------------------------------------- printing
function print(result, a, { copies }) {
  const s = scenarios[result.name], per = s.per ?? 1, each = ns => ns / a.count;
  console.log(`\n${result.name}: ${s.about}\n${a.count} operations${result.pipe ? ' over --remote-debugging-pipe' : ''}, median ${f(ms(median(result.ops.map(o => o.t1 - o.t0))))} ms, mean ${f(ms(each(a.total)))} ms${per > 1 ? ` (${f(ms(each(a.total)) / per * 1000, 1)} us for each of ${per})` : ''}, recorder on`);
  console.log('\nWall time of one operation (mean; every instant counted once)');
  console.log(table([['', 'ms', '%'], ...PARTS.filter(k => a.parts[k] > 0).map(k => [k, f(ms(each(a.parts[k]))), f(100 * a.parts[k] / a.total, 1)]),
    ['sum', f(ms(each(sum(Object.values(a.parts))))), f(100 * sum(Object.values(a.parts)) / a.total, 1)]]));
  if (Object.keys(a.phases).length) {
    console.log('\nParts of the operation as the client sees them (mean ms)');
    const used = PARTS.filter(k => a.parts[k] > 0);
    console.log(table([['', 'total', ...used], ...Object.entries(a.phases).map(([k, v]) =>
      [k, f(ms(sum(v.map(x => x.t1 - x.t0)) / v.length)), ...used.map(u => f(ms(sum(v.map(x => x.split[u])) / v.length)))])]));
  }
  console.log('\nPer process (mean of one operation; processes overlap, so these do not add up to the wall time)');
  console.log(table([['', 'processes', 'busy ms', 'CPU ms', 'waits for timer', 'waits for input', 'wakeups', 'reads', 'KB in', 'writes', 'KB out', ...(copies ? ['KB copied'] : [])],
    ...Object.entries(a.roles).map(([k, r]) => [k, r.pids, f(ms(each(r.busy))), f(ms(each(r.cpu))), f(ms(each(r.timer))), f(ms(each(r.event))), f(each(r.wakes), 1),
      f(each(r.reads), 1), f(each(r.in) / 1024, 1), f(each(r.writes), 1), f(each(r.out) / 1024, 1), ...(copies ? [f(each(r.copied) / 1024, 1)] : [])])]));
  for (const role of ['host', 'page', 'service worker', 'factory']) {
    const rows = Object.entries(a.triggers[role] ?? {}).sort((x, y) => y[1].busy - x[1].busy);
    if (!rows.length) continue;
    console.log(`\n${role}: work after each kind of wakeup (mean of one operation)`);
    console.log(table([['woken by', 'times', 'busy ms', 'us each', 'longest us', ...(copies ? ['KB copied'] : [])], ...rows.slice(0, 10).map(([k, t]) =>
      [k, f(t.n / a.count, 1), f(ms(each(t.busy))), f(t.busy / t.n / 1000, 1), f(t.max / 1000, 0), ...(copies ? [f(each(t.copied) / 1024, 1)] : [])])]));
  }
  if (Object.keys(a.tls).length) {
    console.log('\nCalls to the TLS library, with the socket calls inside them (mean of one operation)');
    console.log(table([['', 'calls', 'working ms', 'CPU ms', 'waiting ms', 'resumed'], ...Object.entries(a.tls).sort((x, y) => y[1].t - x[1].t).map(([k, t]) =>
      [k, f(t.n / a.count, 1), f(ms(each(t.t - t.waited))), f(ms(each(t.cpu))), f(ms(each(t.waited))), /^handshake/.test(k) ? f(t.resumed / a.count, 1) : ''])]));
  }
  const calls = Object.entries(a.syscalls).sort((x, y) => y[1].t - x[1].t).slice(0, 12);
  if (calls.length) {
    console.log('\nCalls inside that work (mean of one operation)');
    console.log(table([['', 'calls', 'ms', 'KB', 'KB a call', 'buffer full'], ...calls.map(([k, c]) => [k, f(c.n / a.count, 1), f(ms(each(c.t))), f(c.bytes / a.count / 1024, 1), f(c.bytes / c.n / 1024, 1), c.full || ''])]));
  }
  const loads = Object.entries(a.loads);
  if (loads.length) console.log('\nLibraries loaded: ' + loads.map(([k, l]) => `${k} ${f(ms(l.t / l.n))} ms x ${l.n}`).join(', '));
  if (Object.keys(a.hops).length) {
    console.log('\nFrom a write until the waiting process runs (us)');
    console.log(table([['', 'times', 'median', 'p95', 'total ms per op'], ...Object.entries(a.hops).map(([k, h]) => [k, f(h.length / a.count, 1), f(median(h) / 1000, 1), f(quantile(h, .95) / 1000, 1), f(ms(sum(h) / a.count))])]));
  }
  if (a.timers.length) {
    const by = new Map();
    for (const t of a.timers) { const k = ms(t.asked); const b = by.get(k) ?? { n: 0, slept: 0 }; b.n++; b.slept += t.slept; by.set(k, b); }
    console.log('\nHost sleeps that ended with a timer');
    console.log(table([['poll timeout ms', 'times per op', 'slept ms each', 'slept ms per op'], ...[...by].sort((x, y) => y[1].slept - x[1].slept).slice(0, 8).map(([k, b]) => [k, f(b.n / a.count, 1), f(ms(b.slept / b.n)), f(ms(b.slept / a.count))])]));
  }
  for (const line of checks(result, a)) console.log(line);
}
// The split adds up by construction, so compare it with things measured apart:
// the kernel's CPU count for the host, and the client's own clock for phases.
function checks(result, a) {
  const out = ['\nChecks'], partSum = sum(Object.values(a.parts));
  out.push(`  parts ${f(ms(partSum))} ms of ${f(ms(a.total))} ms measured by the client (${f(100 * partSum / a.total, 2)}%), unexplained ${f(100 * a.parts.unexplained / a.total, 2)}%`);
  if (a.kernel) {
    const k = a.kernel;
    // The CPU count includes entering and leaving poll, which is not "busy".
    // Waiting for a processor falls in "busy" or, right after a poll, in "wakeup".
    out.push(`  host CPU: ${f(ms(a.host.cpu))} ms from the recorder, ${f(ms(k.cpu))} ms from the kernel (${f(100 * a.host.cpu / k.cpu, 1)}%)`);
    out.push(`  host busy ${f(ms(a.host.busy))} ms; the kernel has ${f(ms(k.cpu))} ms of CPU and ${f(ms(k.delay))} ms of waiting for a processor`);
  }
  const shakes = Object.entries(a.tls).filter(([k]) => /^handshake/.test(k)).map(([, t]) => t), served = result.handshakes.filter(e => a.inside(e[0])).length;
  if (shakes.length || served) out.push(`  TLS handshakes: ${sum(shakes.map(t => t.n))} from the recorder, ${served} from the server`);
  if (scenarios[result.name].over && !Object.keys(a.tls).length) out.push('  WARNING: no TLS call was seen. Does GIO use something other than GnuTLS here?');
  const worker = a.roles['service worker'];
  if (worker) out.push(`  service worker: ${f(ms(a.parts['service worker']))} ms in the breakdown, ${f(ms(worker.busy))} ms busy`);
  const phased = sum(Object.values(a.phases).flat().map(p => p.t1 - p.t0));
  if (phased) out.push(`  named phases cover ${f(100 * phased / a.total, 2)}% of the operation`);
  return out;
}
function timeline(result, a, index, limit) {
  const o = result.ops[index], lines = [];
  const say = (t, who, text) => { if (t >= o.t0 && t <= o.t1) lines.push([t, who, text]); };
  for (const [label, t0] of o.phases) say(t0, 'client', `-- ${label}`);
  for (const t of result.sends) say(t, 'client', 'send');
  for (const t of result.receives) say(t, 'client', 'receive');
  for (const [t0, t1, url] of result.log) { say(t0, 'server', url); if (t1) say(t1, 'server', 'done ' + url); }
  for (const p of a.procs.values()) {
    const who = p.role === 'page' ? `${p.service ? 'worker' : 'page'} ${p.n}` : p.role;
    if (p.role === 'other') continue;
    say(p.start, who, `starts (pid ${p.pid})`);
    say(p.end, who, 'killed');
    for (const w of p.waits) {
      if (p.role === 'factory' && w.why === 'timer') continue;
      if (w.t1 < Infinity) say(w.t1, who, `wakes after ${f(ms(w.t1 - w.t0))} ms: ${w.why}${w.why === 'timer' ? ` (asked for ${w.r.arg} ms)` : ''}, busy ${f(ms(w.until - w.t1))} ms`);
    }
    for (const r of p.recs) {
      const took = r.t1 - r.t0, slow = took > 50e3 ? ` in ${f(ms(took))} ms` : '';
      if (r.op === 'write') say(r.t0, who, `writes ${r.ret} B to ${r.to?.kind ?? (r.fd === 1 ? 'host' : 'fd ' + r.fd)}${r.to?.kind === 'client' ? '' : r.to?.kind === 'net' ? '' : ': ' + lineName(r.data.toString('latin1'))}${slow}`);
      else if (r.op === 'read' && r.ret > 0 && !(p.role === 'page' && r.fd === 0)) say(r.t0, who, `reads ${r.ret} B from ${r.to?.kind ?? 'file'}${slow}`);
      else if (['fork', 'dlopen', 'connect', 'exec'].includes(r.op)) say(r.t0, who, `${r.op} ${r.op === 'connect' ? r.to?.kind ?? '' : r.data}${slow}`);
    }
  }
  for (const [t0, t1] of result.handshakes) { say(t0, 'server', 'TLS connection opens'); if (t1) say(t1, 'server', 'TLS handshake done'); }
  for (const p of a.procs.values()) for (const r of p.tls) if (r.t1 - r.t0 > 50e3 || r.name === 'handshake')
    say(r.t0, p.role, `TLS ${r.name}${r.thread ? ' in a helper thread' : ''}: ${f(ms(r.t1 - r.t0))} ms${r.arg ? ', resumed' : ''}`);
  lines.sort((x, y) => x[0] - y[0]);
  console.log(`\nTimeline of operation ${index + 1} (ms since its start${lines.length > limit ? `; first ${limit} of ${lines.length} lines, --lines for more` : ''})`);
  for (const [t, who, text] of lines.slice(0, limit)) console.log(`  ${f(ms(t - o.t0)).padStart(9)}  ${who.padEnd(8)}  ${text}`);
}

// ------------------------------------------------------------------ commands
async function traced(server, name, { n, copies, sample, pipe, plant = {} }) {
  const rec = recorder(copies, sample, plant);
  try {
    const result = await run('goose', name, { env: rec.env, pipe, plant, server, n, around });
    return [result, analyse(result, rec.read())];
  } finally { rec.remove(); }
}
const mid = r => ms(median(r.ops.map(o => o.t1 - o.t0)));
async function compare(server, names, { n, json, pipe }) {
  const columns = [['host', 'host'], names.some(k => scenarios[k].over) && ['TLS', 'TLS'], ['engine', 'engine'], names.some(k => scenarios[k].group === 'sw') && ['worker', 'service worker'],
    ['both', 'host and engine'], ['factory', 'factory'], ['timer', 'host timer'], names.some(k => scenarios[k].over) && ['handshake', 'handshake wait'], ['wakeup', 'wakeup'], ['server+net', 'server', 'network'], ['client', 'client']].filter(Boolean);
  const rows = [['scenario', 'Goose ms', 'Chromium ms', 'Goose/Chr', 'recorder', ...columns.map(c => c[0] + ' %')]];
  const data = {}, slow = [];
  console.log(table(rows));
  for (const name of names) {
    try {
      const plain = mid(await run('goose', name, { server, n, pipe }));
      let chromium = NaN;
      try { chromium = mid(await run('chromium', name, { server, pipe, n: n ?? Math.max(3, scenarios[name].n >> 1) })); } catch (e) { slow.push(`${name}: Chromium failed: ${e.message.split('\n')[0]}`); }
      const [result, a] = await traced(server, name, { n, pipe });
      const pct = k => f(100 * sum(k.map(x => a.parts[x])) / a.total, 0);
      const row = [name, f(plain), f(chromium), f(plain / chromium, 2), `${mid(result) >= plain ? '+' : ''}${f(100 * (mid(result) / plain - 1), 0)}%`, ...columns.map(([, ...k]) => pct(k))];
      rows.push(row);
      data[name] = { goose: plain, chromium, traced: mid(result), parts: Object.fromEntries(PARTS.map(k => [k, ms(a.parts[k] / a.count)])), checks: checks(result, a).slice(1).map(x => x.trim()) };
      console.log(table([rows[0], row]).split('\n')[1]);
    } catch (e) { slow.push(`${name}: ${e.message.split('\n')[0]}`); }
  }
  console.log('\n' + table(rows));
  for (const line of slow) console.log(line);
  if (json) writeFileSync(json, JSON.stringify(data, null, 1));
}
// Each scenario over the WebSocket and over the pipe, in turn so that a change
// in the machine's speed hits both.
async function transports(server, names, { n, json }) {
  const rows = [['scenario', 'Goose WS ms', 'pipe ms', 'pipe/WS', 'host CPU WS ms', 'pipe ms', 'Chromium WS ms', 'pipe ms', 'pipe/WS']], data = {}, slow = [];
  for (const name of names) {
    try {
      const time = async kind => {
        const ops = { false: [], true: [] };
        for (const pipe of [false, true, true, false]) ops[pipe].push(...(await run(kind, name, { server, n: n ?? Math.max(3, scenarios[name].n >> 1), pipe })).ops);
        return [mid({ ops: ops.false }), mid({ ops: ops.true })];
      };
      const goose = await time('goose'), chromium = await time('chromium'), cpu = [];
      for (const pipe of [false, true]) { const [, a] = await traced(server, name, { n, pipe }); cpu.push(ms(a.host.cpu / a.count)); }
      rows.push([name, f(goose[0]), f(goose[1]), f(goose[1] / goose[0], 2), f(cpu[0]), f(cpu[1]), f(chromium[0]), f(chromium[1]), f(chromium[1] / chromium[0], 2)]);
      data[name] = { goose, chromium, hostCpu: cpu };
    } catch (e) { slow.push(`${name}: ${e.message.split('\n')[0]}`); }
  }
  console.log(table(rows));
  for (const line of slow) console.log(line);
  if (json) writeFileSync(json, JSON.stringify(data, null, 1));
}
// Plants a delay of known size and looks for it in the part it belongs to.
const PLANTS = [
  { name: 'https-new', plant: { tls: 5 }, times: 20, part: 'TLS', what: 'sleep in the handshake call' },
  { name: 'https-new', plant: { handshake: 5 }, times: 20, part: 'handshake wait', what: 'server starts the handshake late' },
  { name: 'sw-cached', plant: { worker: 2 }, times: 50, part: 'service worker', what: 'loop in the fetch event' },
  { name: 'sw-passed', plant: { server: 5 }, times: 50, part: 'server', what: 'server holds the request' },
  { name: 'ping-host', plant: { host: 2 }, times: 50, part: 'host', what: 'sleep after each read' },
  { name: 'ping-host', plant: { host: 2 }, times: 50, part: 'host', what: 'the same over the pipe', pipe: true },
];
async function prove() {
  const rows = [['scenario', 'part', 'planted ms', 'found in the part', '%', 'in the total', 'all other parts', '']];
  let good = true;
  for (const { name, plant, times, part, what, pipe } of PLANTS) {
    const seen = [];
    for (const p of [{}, plant]) {
      const server = await startServer({ tls: !!scenarios[name].over, plant: p });
      try { const [, a] = await traced(server, name, { n: 5, pipe, plant: p }); seen.push({ part: ms(a.parts[part] / a.count), total: ms(a.total / a.count) }); } finally { server.stop(); }
    }
    const want = Object.values(plant)[0] * times, got = seen[1].part - seen[0].part, total = seen[1].total - seen[0].total, ok = Math.abs(got / want - 1) < .15;
    good &&= ok;
    rows.push([`${name}: ${what}`, part, f(want, 0), f(got, 1), f(100 * got / want, 0), f(total, 1), f(total - got, 1), ok ? 'ok' : 'WRONG']);
  }
  console.log(table(rows));
  if (!good) process.exitCode = 1;
}

const args = process.argv.slice(2);
if (args[0] === '--serve') serve(args[1], JSON.parse(args[2]));
else {
  // Leave no recording or certificate behind when interrupted.
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => process.exit(1));
  const take = (name, fallback) => { const i = args.indexOf(name); return i < 0 ? fallback : args.splice(i, 2)[1]; };
  const has = name => { const i = args.indexOf(name); if (i >= 0) args.splice(i, 1); return i >= 0; };
  const n = Number(take('--n', 0)) || undefined, json = take('--json'), lines = Number(take('--lines', 120));
  const showTimeline = has('--timeline'), copies = has('--copies'), sample = has('--sample') ? 250 : 0, all = has('--table'), pipe = has('--pipe'), both = has('--transports'), planted = has('--prove');
  // A group's name stands for its scenarios.
  const group = g => Object.keys(scenarios).filter(k => (scenarios[k].group ?? 'core') === g);
  args.splice(0, args.length, ...args.flatMap(x => group(x).length ? group(x) : x));
  const unknown = args.filter(x => !scenarios[x]);
  if (unknown.length || !(args.length || all || both || planted)) {
    if (unknown.length) console.error(`Unknown: ${unknown.join(' ')}\n`);
    console.log(`node tools/perf/host/hostprof.mjs SCENARIO... [--pipe] [--timeline] [--lines N] [--copies] [--sample] [--n N] [--json FILE]\nnode tools/perf/host/hostprof.mjs --table [core|https|sw|SCENARIO...] [--pipe] [--n N] [--json FILE]\nnode tools/perf/host/hostprof.mjs --transports [SCENARIO...] [--n N] [--json FILE]\nnode tools/perf/host/hostprof.mjs --prove\n\n` + table(Object.entries(scenarios).map(([k, s]) => [k, s.about])).replace(/^(  \S+)( +)(\S.*)$/gm, (_, a, b, c) => a.padEnd(20) + c));
    process.exit(unknown.length ? 1 : 0);
  }
  if (planted) { await prove(); process.exit(); }
  const names = args.length ? args : both ? ['ping-host', 'ping-page', 'evaluate-many', 'result-string', 'result-json', 'send-large', 'screenshot-large', 'tab', 'navigate'] : group('core');
  const server = await startServer({ tls: names.some(k => scenarios[k].over) });
  try {
    if (all) await compare(server, names, { n, json, pipe });
    else if (both) await transports(server, names, { n, json });
    else for (const name of names) {
      const [result, a] = await traced(server, name, { n, copies, sample, pipe });
      print(result, a, { copies });
      if (sample) hot(a, result);
      if (showTimeline) timeline(result, a, Math.floor(a.count / 2), lines);
      if (json) writeFileSync(json, JSON.stringify({ ops: result.ops, parts: a.parts, roles: a.roles, triggers: a.triggers, syscalls: a.syscalls, tls: a.tls }, null, 1));
    }
  } catch (e) { console.error(e.message); process.exitCode = 1; } finally { server.stop(); }
}
