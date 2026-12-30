// Join the name section of a wasm module with the address table that
// wtime-aot --function-map wrote, and find the source line of each function.
//   node names.mjs PROGRAM OUT.json SOURCE_DIR...
// PROGRAM.wasm and PROGRAM.new.map must be next to PROGRAM.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const [program, out, ...dirs] = process.argv.slice(2);
const wasm = readFileSync(program + '.wasm');
let at = 8;
const leb = () => { let r = 0, s = 1; for (;;) { const b = wasm[at++]; r += (b & 127) * s; s *= 128; if (b < 128) return r; } };
const text = () => { const n = leb(); return wasm.toString('utf8', at, at += n); };
const names = new Map(), inTable = new Set();
while (at < wasm.length) {
  const id = wasm[at++], size = leb(), end = at + size;
  if (id === 0 && text() === 'name') {
    while (at < end) {
      const sub = wasm[at++], stop = leb() + at;
      if (sub === 1) for (let n = leb(); n > 0; n--) { const i = leb(); names.set(i, text()); }
      at = stop;
    }
  } else if (id === 9) {
    // Functions that can be called through a table.
    for (let n = leb(); n > 0; n--) {
      const kind = leb();
      if (kind > 3) { console.error(`names.mjs: element segment of kind ${kind} is not read`); break; }
      if (kind === 2) leb();
      if (kind === 0 || kind === 2) { while (wasm[at++] !== 0x0b); }
      if (kind !== 0) at++;
      for (let k = leb(); k > 0; k--) inTable.add(leb());
    }
  }
  at = end;
}
if (!names.size) throw new Error(`${program}.wasm has no names`);

const places = new Map(), root = resolve(import.meta.dirname, '../../..');
for (const dir of dirs) for (const file of readdirSync(dir).filter(f => f.endsWith('.goose'))) {
  const lines = readFileSync(join(dir, file), 'utf8').split('\n');
  const label = (dir.includes('stdlib') ? 'stdlib/' : 'src/') + file;
  lines.forEach((l, i) => {
    const m = /^\s*(?:(?:export|inline|recursive|trusted|simd) +)*fn +(?:\w+::)?(\w+)/.exec(l);
    if (!m) return;
    if (!places.has(m[1])) places.set(m[1], []);
    places.get(m[1]).push([file.slice(0, -6), `${label}:${i + 1}`]);
  });
}
// The same name in several files: functions of a file are near each other in the program.
const sure = [...names].filter(([, n]) => places.get(n)?.length === 1).map(([i, n]) => [i, places.get(n)[0][0]]).sort((a, b) => a[0] - b[0]);
const find = (index, name) => {
  const all = places.get(name);
  if (!all) return ['', ''];
  if (all.length === 1) return all[0];
  const near = sure.toSorted((a, b) => Math.abs(a[0] - index) - Math.abs(b[0] - index)).slice(0, 40);
  for (const [, module] of near) { const hit = all.find(p => p[0] === module); if (hit) return hit; }
  return all[0];
};
const seen = new Map(), functions = [];
const map = readFileSync(program + '.new.map', 'utf8').trim().split('\n').map(l => l.split(' ')).map(([a, i]) => [parseInt(a, 16), +i]);
for (const [address, index] of map.sort((a, b) => a[1] - b[1])) {
  const plain = names.get(index) ?? `wasm_function_${index}`, [module, place] = find(index, plain);
  const full = module ? `${module}.${plain}` : plain, n = (seen.get(full) ?? 0) + 1;
  seen.set(full, n);
  functions.push([address, n > 1 ? `${full}__v${n}` : full, place, inTable.has(index) ? 1 : 0]);
}
functions.sort((a, b) => a[0] - b[0]);
// The runtime's own code (copying, growing memory, system calls) follows the last function.
functions.at(-1)[1] = '[runtime]';
writeFileSync(out, JSON.stringify(functions));
console.error(`${relative(root, resolve(program))}: ${functions.length} functions, ${functions.filter(f => f[2]).length} with a source line`);
