// A process's private memory by what it is for, from /proc. The program is WebAssembly made native, so its
// arrays all lie in one linear memory and can't be told apart by address.
import { readFileSync } from 'node:fs';
export const PARTS = ['linear memory (arrays and heap)', 'program', 'stack'];
export function parts(pid) {
  const out = Object.fromEntries(PARTS.map(p => [p, 0]));
  let text;
  try { text = readFileSync(`/proc/${pid}/smaps`, 'utf8'); } catch { return null; }
  let to = null, end = 0, program = false;
  for (const line of text.split('\n')) {
    const m = /^([0-9a-f]+)-([0-9a-f]+) (\S+) \S+ \S+ \S+\s*(.*)$/.exec(line);
    if (m) {
      const [, start, stop, , path] = m;
      // The program's own zeroed data follows it without a gap and without a name.
      program = /^\//.test(path) || (program && !path && parseInt(start, 16) === end);
      end = parseInt(stop, 16);
      to = path === '[stack]' ? 'stack' : program ? 'program' : 'linear memory (arrays and heap)';
      continue;
    }
    const d = /^Private_Dirty:\s+(\d+)/.exec(line);
    if (d) out[to] += d[1] * 1024;
  }
  return out;
}
