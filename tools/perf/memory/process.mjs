// A process's private memory by what it is for, from /proc and the addresses of the engine's arrays.
import { readFileSync } from 'node:fs';
const PAGE = 4096;
export const PARTS = ['arrays, in use', 'arrays, unused capacity', 'JIT code', 'C heap and JIT stack', 'libraries and program', 'stack'];
export function parts(pid, regions) {
  const out = Object.fromEntries(PARTS.map(p => [p, 0]));
  let text;
  try { text = readFileSync(`/proc/${pid}/smaps`, 'utf8'); } catch { return null; }
  const list = [];
  for (let i = 0; i < regions.length; i += 2) if (regions[i]) list.push({ at: Math.floor(regions[i] / PAGE) * PAGE, end: Math.ceil((regions[i] + regions[i + 1]) / PAGE) * PAGE, dirty: 0 });
  list.sort((a, b) => a.at - b.at);
  // No array is reserved more than this, so a map further on is not its.
  const find = at => { let lo = 0, hi = list.length; while (lo < hi) { const m = (lo + hi) >> 1; if (list[m].at <= at) lo = m + 1; else hi = m; } const r = list[lo - 1]; return r && at - r.at < 2 ** 36 ? r : null; };
  let to = null, end = 0, program = false;
  for (const line of text.split('\n')) {
    const m = /^([0-9a-f]+)-([0-9a-f]+) (\S+) \S+ \S+ \S+\s*(.*)$/.exec(line);
    if (m) {
      const at = parseInt(m[1], 16), [, , stop, flags, path] = m;
      // The program's own zeroed data follows it without a gap and without a name.
      program = /^\//.test(path) || (program && !path && at === end);
      end = parseInt(stop, 16);
      to = path === '[heap]' ? 'C heap and JIT stack' : path.startsWith('[') ? 'stack' : flags.includes('x') && !path ? 'JIT code'
        : find(at) ?? (program ? 'libraries and program' : 'C heap and JIT stack');
      if (typeof to === 'object' && path && at !== to.at && !/ks-(engine|serve)/.test(path)) to = 'libraries and program';
      continue;
    }
    const d = /^Private_Dirty:\s+(\d+)/.exec(line);
    if (d && +d[1]) { if (typeof to === 'string') out[to] += d[1] * 1024; else to.dirty += d[1] * 1024; }
  }
  // Pages past the end were used once and not given back. Untouched pages below it aren't dirty,
  // so the smaller of the two is what is in use.
  for (const r of list) { const used = Math.min(r.dirty, r.end - r.at); out['arrays, in use'] += used; out['arrays, unused capacity'] += r.dirty - used; }
  return out;
}
