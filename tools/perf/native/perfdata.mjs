// Read perf.data and find the callers of each sample. Compiled functions keep
// no frame pointers and there is no unwind table, so this walks the recorded copy of the
// stack: the next caller is the first word that points behind a call of the
// function we are in.
import { closeSync, openSync, fstatSync, readFileSync, readSync } from 'node:fs';

function program(file, functions) {
  const code = readFileSync(file), text = [];
  for (let i = 0, at = Number(code.readBigUInt64LE(32)); i < code.readUInt16LE(56); i++, at += 56)
    if (code.readUInt32LE(at) === 1 && code.readUInt32LE(at + 4) & 1)
      text.push({ off: Number(code.readBigUInt64LE(at + 8)), va: Number(code.readBigUInt64LE(at + 16)), size: Number(code.readBigUInt64LE(at + 32)) });
  const starts = functions.map(f => f[0]), entry = new Map(starts.map((a, i) => [a, i]));
  const seg = ip => text.find(t => ip >= t.va && ip < t.va + t.size);
  const find = ip => { let lo = 0, hi = starts.length; while (lo < hi) { const m = (lo + hi) >> 1; if (starts[m] <= ip) lo = m + 1; else hi = m; } return lo - 1; };
  // Tail calls: a jump right to the start of another function.
  const from = new Map();
  for (const t of text) for (let i = t.off, end = t.off + t.size - 5; i < end; i++) {
    if (code[i] !== 0xe9) continue;
    const to = entry.get(t.va + (i - t.off) + 5 + code.readInt32LE(i + 1));
    if (to === undefined) continue;
    const by = find(t.va + i - t.off);
    if (by >= 0 && by !== to) { if (!from.has(to)) from.set(to, new Set()); from.get(to).add(by); }
  }
  const reach = new Map();
  const leads = f => { // functions whose call can end up in f
    if (!reach.has(f)) { const all = new Set([f]); for (const x of all) for (const y of from.get(x) ?? []) all.add(y); reach.set(f, all); }
    return reach.get(f);
  };
  // What the call before a return address calls: an index, -1 for a call through a pointer, or null.
  const calls = new Map();
  const called = ip => {
    if (calls.has(ip)) return calls.get(ip);
    let r = null;
    const t = seg(ip);
    if (t && ip - 7 >= t.va) {
      const i = t.off + ip - t.va;
      if (code[i - 5] === 0xe8) { const to = ip + code.readInt32LE(i - 4); r = entry.get(to) ?? (seg(to) ? ['into', find(to)] : null); }
      if (r === null) for (const [n, mod] of [[2, 3], [3, 1], [3, 0], [6, 2], [7, 0], [7, 2]]) // ff /2 in its lengths
        if (code[i - n] === 0xff && (code[i - n + 1] >> 3 & 7) === 2 && code[i - n + 1] >> 6 === mod) { r = -1; break; }
    }
    calls.set(ip, r);
    return r;
  };
  return { find, called, leads, functions };
}

export function read(path, binaries, onSample) {
  const programs = new Map(Object.entries(binaries).map(([name, b]) => [name, program(b.file, b.functions)]));
  const fd = openSync(path, 'r');
  const at = (pos, n) => { const b = Buffer.alloc(n); if (readSync(fd, b, 0, n, pos) < n) throw new Error('perf.data ends early'); return b; };
  const head = at(0, 72), num = i => Number(head.readBigUInt64LE(i));
  if (head.toString('latin1', 0, 8) !== 'PERFILE2') throw new Error('not a perf.data file');
  const attr = at(num(24), 112), type = Number(attr.readBigUInt64LE(24)), regs = attr.readBigUInt64LE(80);
  const bit = n => (type & (1 << n)) !== 0;
  if (bit(4) || bit(10) || bit(11)) throw new Error('perf recorded fields that are not read here');
  let spIndex = 0, regCount = 0;
  for (let i = 0n; i < 64n; i++) if (regs >> i & 1n) { if (i < 7n) spIndex++; regCount++; }
  const start = num(40), size = num(48) || fstatSync(fd).size - start;
  const own = new Map(), parent = new Map();
  let cut = 0, lost = 0, pos, buf, base;
  // The records of different processors are not in order, so read who is who first.
  const comm = { get: pid => { while (!own.has(pid) && parent.has(pid)) pid = parent.get(pid); return own.get(pid); } };
  for (const first of [true, false]) for (pos = base = start, buf = Buffer.alloc(0); pos < start + size;) {
    if (pos + 65536 > base + buf.length && base + buf.length < start + size) { base = pos; buf = at(base, Math.min(1 << 24, start + size - base)); }
    let p = pos - base;
    const kind = buf.readUInt32LE(p), length = buf.readUInt16LE(p + 6), misc = buf.readUInt16LE(p + 4);
    if (!length) break;
    pos += length; p += 8;
    if (kind === 3) { const pid = buf.readUInt32LE(p); if (pid === buf.readUInt32LE(p + 4)) own.set(pid, buf.toString('latin1', p + 8, buf.indexOf(0, p + 8))); }
    else if (kind === 7) { const pid = buf.readUInt32LE(p), ppid = buf.readUInt32LE(p + 4); if (pid !== ppid) parent.set(pid, ppid); }
    else if (kind === 2 && first) lost += Number(buf.readBigUInt64LE(p + 8));
    if (kind !== 9 || first) continue;
    if (bit(16)) p += 8;
    const ip = Number(buf.readBigUInt64LE(p)); p += 8;
    const pid = buf.readUInt32LE(p); p += 8;
    const time = Number(buf.readBigUInt64LE(p)); p += 8;
    for (const b of [3, 6, 9, 7, 8]) if (bit(b)) p += 8;
    if (bit(5)) p += 8 + 8 * Number(buf.readBigUInt64LE(p));
    let sp = 0, room = 0, stackAt = 0;
    let user = ip;
    if (bit(12)) {
      const abi = buf.readUInt32LE(p); p += 8;
      if (abi) { sp = Number(buf.readBigUInt64LE(p + 8 * spIndex)); user = Number(buf.readBigUInt64LE(p + 8 * (spIndex + 1))); p += 8 * regCount; }
    }
    if (bit(13)) { const n = Number(buf.readBigUInt64LE(p)); stackAt = p + 8; if (n) room = Number(buf.readBigUInt64LE(p + 8 + n)); }
    const name = comm.get(pid) ?? '?', prog = programs.get(name);
    const names = [];
    if ((misc & 7) === 1) names.push('[kernel]');
    if (!prog) names.push(`[${name}]`);
    else {
      let f = prog.find(user), i = 0;
      names.push(f < 0 ? '[runtime]' : prog.functions[f][1]);
      while (names.length < 2000) {
        let next = -1;
        const leads = f < 0 ? null : prog.leads(f), table = f < 0 || [...leads].some(x => prog.functions[x][3]);
        for (; i + 8 <= room; i += 8) {
          if (buf.readUInt16LE(stackAt + i + 6) || buf.readUInt16LE(stackAt + i + 4)) continue; // the program is below 4 GiB
          const ret = buf.readUInt32LE(stackAt + i), to = prog.called(ret);
          if (to === null) continue;
          if (to === -1 ? table : Array.isArray(to) ? f < 0 || leads.has(to[1]) : f < 0 || leads.has(to)) { next = prog.find(ret); i += 8; break; }
        }
        if (i + 8 > room && next < 0) break;
        f = next;
        names.push(f < 0 ? '[runtime]' : prog.functions[f][1]);
      }
      if (room && !names.some(n => /^ks_(engine|host)\.main$/.test(n))) cut++;
    }
    onSample({ pid, time, comm: name, names: names.reverse() });
  }
  closeSync(fd);
  return { cut, lost, parent, comm };
}
