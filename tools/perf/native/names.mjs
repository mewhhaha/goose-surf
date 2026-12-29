// Map the hashed C names of the Goose compiler (g_fn_0123456789ab) back to
// Goose functions, and write a header that gives them readable names.
//
//   GOOSE_STDLIB=DIR node names.mjs GOOSEW SOURCE_ROOT WORK_DIR OUT_DIR
//
// A hash depends on a function's file and name, not on its body or on the
// optimization level. So compile a copy of the sources in which every function
// starts with a text that names it, and look for that text in the C.
// The path of the standard library counts too. DIR gets a copy of it here. The
// real build has to use the same DIR.
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { basename, dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';

const [goosew, root, work, out] = process.argv.slice(2).map(p => resolve(p));
const run = promisify(execFile);

// Returns the index of the { that opens the body of the function whose header
// starts at `at`, or -1 for a declaration.
function bodyStart(text, at) {
  let depth = 0;
  for (let i = at; i < text.length; i++) {
    const c = text[i];
    if (c === '/' && text[i + 1] === '/') { i = text.indexOf('\n', i); if (i < 0) return -1; }
    else if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (!depth && c === ';') return -1;
    else if (!depth && c === '{') return i;
  }
  return -1;
}

const functions = [];
function mark(dir, label) {
  for (const file of readdirSync(dir).filter(f => f.endsWith('.goose'))) {
    const path = join(dir, file);
    const text = readFileSync(path, 'utf8');
    let to = '', done = 0;
    for (const m of text.matchAll(/^[ \t]*(?:(?:export|inline|recursive|trusted|simd) +)*fn +([\w:]+)/gm)) {
      const brace = bodyStart(text, m.index + m[0].length);
      if (brace < 0 || m.index < done) continue;
      const line = text.slice(0, m.index).split('\n').length;
      to += `${text.slice(done, brace + 1)} let ksp__ = "KSP${functions.length};";`;
      functions.push({ module: file.slice(0, -6), name: m[1].replaceAll('::', '_'), at: `${label}/${file}:${line}` });
      done = brace + 1;
    }
    writeFileSync(path, to + text.slice(done));
  }
}

const std = resolve(process.env.GOOSE_STDLIB);
const originalStd = join(dirname(goosew), 'stdlib');
const copyStd = () => {
  rmSync(std, { recursive: true, force: true });
  cpSync(originalStd, std, { recursive: true });
};
rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });
cpSync(join(root, 'src'), join(work, 'src'), { recursive: true });
copyStd();
mark(join(work, 'src'), 'src');
mark(std, 'stdlib');

const names = new Map();
await Promise.all(['ks_engine', 'ks_host'].map(async source => {
  const split = join(work, source);
  mkdirSync(split);
  await run(goosew, [`src/${source}.goose`, '--target', 'native', '-O0', '--debug', '--stack-reserve', '64G',
    '--c-split-dir', split, '--c-units', '4', '-o', join(split, 'all.c')], { cwd: work, maxBuffer: 1 << 28 });
  for (const file of readdirSync(split).filter(f => f.startsWith('unit-'))) {
    const c = readFileSync(join(split, file), 'latin1');
    const defs = [...c.matchAll(/^G_FN [^\n;]*?\bg_fn_([0-9a-f]+)\([^\n;]*\) ?\{$/gm)];
    const externs = new Map([...c.matchAll(/^#define g_ext_([0-9a-f]+) (\w+)$/gm)].map(m => [m[1], m[2]]));
    defs.forEach((d, i) => {
      const body = c.slice(d.index, defs[i + 1]?.index);
      const id = /"KSP(\d+);"/.exec(body);
      // A closure has no name. Take the first line of it that can fail.
      const at = /"([^"\n]+)\.goose",(\d+)/.exec(body);
      // The compiler wraps the C functions that Goose code calls.
      const foreign = externs.get(d[1]);
      if (id) names.set(d[1], functions[id[1]]);
      else if (foreign) names.set(d[1], { module: 'extern', name: foreign, at: '' });
      else if (at) {
        const file = at[1].replace(/\\([0-7]{3})/g, (_, o) => String.fromCharCode(parseInt(o, 8)));
        names.set(d[1], { module: basename(file), name: `closure_L${at[2]}`, at: `${file}.goose:${at[2]}` });
      }
    });
  }
}));
copyStd();

// Overloads and generic functions compile to several C functions.
const used = new Map(), map = {};
let header = '';
for (const [hash, f] of [...names].sort((a, b) => a[0] < b[0] ? -1 : 1)) {
  const base = `${f.module}__${f.name}`;
  const n = (used.get(base) ?? 0) + 1;
  used.set(base, n);
  const symbol = n === 1 ? base : `${base}__v${n}`;
  header += `#define g_fn_${hash} ${symbol}\n`;
  map[symbol] = f.at;
}
mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'names.h'), header);
writeFileSync(join(out, 'names.json'), JSON.stringify(map));
console.error(`Named ${names.size} compiled Goose functions`);
rmSync(work, { recursive: true, force: true });
