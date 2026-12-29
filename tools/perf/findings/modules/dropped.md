# Leads that did not hold up

Goose first, Chromium second, in ms. Medians of 3, except where the number comes from `run.mjs`.

- Parsing and compiling large bundles: linear, and near Chromium on most. The whole load: three.js 62 / 48, CodeMirror 153 / 107, ECharts 116 / 84, Mermaid 229 / 132, TypeScript 9 MB 405 / 187. Of TypeScript's 274 ms of page CPU, parsing is 98, compiling 98, text conversion 28; of MUI's 366 compiling is 35, of Ant Design's 627 it is 75. The rest is running.
- Compiled code kept on disk or in the host between processes: worth 20 to 200 ms for TypeScript, Monaco and Ant Design, about a tenth of the load for ordinary apps. See the design below; the steps before it bring more.
- `modules-compiled-per-file` of `automation`: done since. Modules are kept per source text in a process; ten frames with one module compile for 44 ms in all. What is left is in `modules-text-copied`.
- Import maps: 500 modules through a map 640 / 260, no more than the same modules without one.
- Dynamic import: importing 100 modules again with new addresses 461 / 251, the same cost per file as `modules-small-files`; importing one already loaded 20 / 25.
- A long chain of imports, 200 files deep: 526 / 339, linear.
- Source maps: a 4.4 MB inline map adds about 80 ms to MUI, Chromium 26. Not followed up.
- Stacks and errors: 2 cases, 9 / 15 and 15 / 9; making many errors 30 / 39; Function.prototype.toString 10 / 6.
- eval and new Function: 5000 small functions 21 / 30, eval 12 / 15, direct eval 4 / 6. Their memory levels off.
- Template compilers: Handlebars 165 / 29, Vue 104 / 44, EJS 30 / 11, ts.transpile 955 / 106. Ordinary interpreting, spread over hundreds of functions; belongs to `engine`.
- Inline event handlers: 2000 of them, first click 250 / 21, or 0.12 ms each and only once.
- WebAssembly: compiling sqlite 20 / 3, encoding a JPEG 317 / 22, sqlite inserts 86 / 26. The interpreter; belongs to `engine`.
- Reading imported names: 300,000 reads 95 / 3 against 27 for a local name. About 0.2 µs each, no app found where it matters.
- Workers: four that load the same code 672 / 272. Each is a process and compiles for itself; only code kept between processes would help.
- Compiled code of dev bundles that wrap each module in eval: 115 / 33, not looked into.
- The throwaway fixes for strings, exports and tagged templates together did not change the Vitest React suite (5.1 s) or the Vite app (about 1.2 s).

## Keeping compiled code: what belongs to a page

Order of work, each step useful alone:

1. Reuse classic scripts with tagged templates (`modules-tagged-template`).
2. Keep code for a while after its frame is gone, with a budget (`modules-frames-gone`), and let modules go under the same budget (`modules-hot-memory`).
3. Find code by the host's number for the body or a hash, without making strings (`modules-text-copied`).
4. Only then between processes: write a compiled unit out (code, constants, function templates, marks, literals) and read it back. `src/es_script_gc.goose` can already move a unit to another place, which is most of what reading back needs. Names must be mapped, as each process numbers them itself.

May be shared: code, constants, function templates, line marks, the source text. Belongs to one page or realm and must be made anew: function objects and scopes, inline caches and counts of the fast loops, template objects, script ids, the address and `import.meta`, the number of the referrer.
