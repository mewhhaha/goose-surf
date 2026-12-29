// Turns what probes-why.goose prints into groups: what is left, who holds it and which line made it.
const T = 2 ** 40, ROOT = 1, OBJ = 2, NODE = 3, ENV = 4, SUSP = 5, STR = 6;
const kindOf = ref => Math.floor(ref / T);
const CLASSES = { 1: 'Array', 5: 'Error', 8: 'String', 10: 'Map', 11: 'Set', 12: 'RegExp', 13: 'Date', 14: 'Promise', 15: 'arguments', 16: 'generator', 17: 'iterator', 18: 'typed array', 19: 'WeakMap', 20: 'WeakSet', 21: 'Proxy', 22: 'ArrayBuffer', 23: 'WeakRef' };
// Roots by the place in the collector's source that names them. Others print as they are there.
const ROOTS = {
  code: 'a constant in compiled code', handle: 'a handle that the client holds', css: 'CSS rules and values', 'css image': 'CSS images',
  names: 'the table of names, which is never cleared', builtin: '(built in)',
  'realm: r.global': 'window', 'roots: es.global': 'window', 'realm: r.window_proxy': 'window', 'realm: r.hooks': '(browser script)', 'realm: r.alone': '(isolated world)',
  'realm: es.realms[r.parent].global': 'window of the parent frame', 'realm: r.intrinsics[i]': '(built in)', 'realm: id': '(built in)', 'realm: r.seed_links[i]': '(built in)', 'realm: obj': '(built in)',
  'realm: r.doc': 'document', 'trace: es.doc': 'document', 'realm: r.focus': 'the focused element', 'trace: es.focus': 'the focused element', 'trace: es.hover': 'the element under the pointer',
  'realm_roots: i': '', 'realm_roots: obj': '(isolated world)', 'realm_roots: es.imgs[c.img].owner': 'a CSS image', 'realm_roots: pin.obj': '(kept for its frame)',
  'roots: t.fn_v': 'a waiting timer', 'roots: es.handles[i]': 'a handle that the client holds', 'roots: es.page_tasks[i].callback': 'a queued task',
  'roots: j.a': 'a queued microtask', 'roots: j.b': 'a queued microtask', 'roots: j.c': 'a queued microtask', 'roots: j.d': 'a queued microtask', 'roots: p': 'an unhandled rejection',
  'roots: es.consts[i]': 'a constant in compiled code', 'trace: i': 'a DevTools node number (the client has seen it)', 'trace: es.stack[i]': 'the stack',
};
const quote = s => JSON.stringify(s);

export class Explained {
  constructor(reply, { site = s => s.fn, repeats, host = false }) {
    this.r = reply; this.site = site; this.repeats = repeats; this.host = host;
    this.steps = new Map(reply.steps.filter(Boolean).map(s => [s[0], s]));
    this.outer = new Map();
    this.windows = new Map(reply.documents.filter(Boolean).filter(f => f[6]).map(f => [f[1], `window of ${['frame', 'removed frame', 'frame'][f[0]]}${f[0] ? '' : ' ' + f[6]}`]));
  }
  siteOf(n) {
    if (!n) return 'before tracking';
    const [fn, line, url, op] = this.r.sites[n - 1];
    if (fn === null) return `outside JavaScript${url ? ', command ' + url : ''}${op ? ', ' + op : ''}`;
    return this.site({ fn, line, url }) + (op ? ', in ' + op : '');
  }
  what(ref) {
    const [, , , , , d] = this.steps.get(ref);
    switch (kindOf(ref)) {
      case STR: return 'string';
      case NODE: return `node ${d[1] === '#text' || d[1] === '' ? '#text' : d[1]}`;
      case ENV: return 'scope';
      case SUSP: return `suspended function ${d}`;
    }
    if (d[0] === 'function') return `function ${this.site({ fn: d[1] || '(anonymous)', line: d[2], url: d[3] })}`;
    if (d[0] === 'native') return `native function ${d[1]}`;
    if (d[0] === 0 && (!d[1] || d[1] === 'Object')) return `{${d[2].map(k => k || 'symbol').join(', ')}}`;
    return d[1] || CLASSES[d[0]] || `object of class ${d[0]}`;
  }
  // From the root down to `ref`, as something like window.app.rows[*].
  path(ref) {
    const chain = [];
    for (let at = ref; at && this.steps.has(at) && chain.length < 9999; at = this.steps.get(at)[1]) chain.push(at);
    const top = chain.at(-1), by = this.steps.get(top)[1];
    let out;
    if (!by) {
      const s = this.steps.get(top), k = kindOf(top);
      out = k === STR ? (s[5][1] ? 'NO KNOWN OWNER, though the collector watches it' : 'NOTHING owns it and the collector does not watch it: never freed')
        : k === NODE ? 'NOTHING refers to it, but the collector does not free this kind of node' : 'NOTHING refers to it';
      if (chain.length === 1) return out;
    } else {
      const l = this.r.labels[by - ROOT * T];
      out = this.windows.has(top) ? this.windows.get(top) : l === 'class' ? `(kept because of its class: the collector does not look for owners of a ${this.what(top)})` : (l === 'builtin' && this.host ? 'the host' : ROOTS[l]) ?? `(engine: ${l})`;
    }
    let before = 0;
    for (let i = chain.length - 1; i >= 0; i--) {
      const [at, , , letter, name, d] = this.steps.get(chain[i]), k = kindOf(at), c = String.fromCharCode(letter);
      if (k === ENV) { if (before === OBJ) out += ' -> scope of ' + this.what(chain[i + 1]); }
      else if (k === SUSP) out += ` -> suspended function ${d}`;
      else if (k === NODE) {
        // The tree lives or dies as one. Say where it was entered and where this ends.
        let j = i;
        while (j > 0 && kindOf(chain[j - 1]) === NODE) j--;
        const end = this.steps.get(chain[j])[5];
        if (end[2] === 9 && out === 'document') out += ` ${end[1]}`;
        else out += (j < i || end[2] === 9 ? ` -> ${end[2] === 9 ? 'document' : `detached tree of ${end[3]}`} -> ${end[1]}` : ` -> node ${end[1]}`);
        i = j;
      } else if (letter) {
        const word = { '.': name === '' ? ' (internal field)' : /^[\w$]+$/.test(name) ? '.' + name : `[${quote(name)}]`, '[': '[*]', v: '.get(*)', k: '.key(*)', _: '.__proto__', g: '.getter ' + name, s: '.setter ' + name,
          '=': before === ENV && out && !out.endsWith('window') ? ' -> variable ' + name : (out ? out + ': ' : '') && name, '#': ` -> variable no. ${name}` }[c];
        out = c === '=' && !out ? name : out + word;
      } else if (before === NODE) out += k === OBJ ? ' (its object)' : ' text';
      else if (before === OBJ) out += k === STR ? ' text' : ' (internal field)';
      before = k;
    }
    return out.replace(/(.{2,40}?)\1{3,}/g, (all, one) => `${one} (${all.length / one.length} times)`);
  }
  // Of everything new on the way to the root, the one nearest to the root.
  outermost(ref) {
    const seen = [];
    let at = ref, best = 0;
    for (; at && this.steps.has(at); at = this.steps.get(at)[1]) {
      if (this.outer.has(at)) { best = this.outer.get(at); break; }
      seen.push(at);
    }
    for (const x of seen.reverse()) { if (!best && this.steps.get(x)[2]) best = x; this.outer.set(x, best); }
    return best;
  }
  // What survives of every batch, by the path of its outermost new thing.
  groups() {
    if (this.done) return this.done;
    const all = new Map(), each = this.r.every;
    for (const ref of this.r.left) {
      const s = this.steps.get(ref);
      if (!s || !(s[2] & 7)) continue; // batch 0 is the trial
      const top = this.outermost(ref), t = this.steps.get(top), key = [this.path(top), this.what(top), t[2] >> 3].join('\n');
      let g = all.get(key);
      if (!g) all.set(key, g = { path: this.path(top), top: this.what(top), holder: this.steps.get(t[1])?.[2], count: 0, bytes: 0, batches: [0, 0, 0, 0], what: {}, sites: {}, text: '' });
      const site = this.siteOf(s[2] >> 3), what = this.what(ref);
      g.count += each; g.bytes += each * s[6]; g.batches[(s[2] & 7) - 1] += each;
      g.what[what] = (g.what[what] ?? 0) + each;
      const w = g.sites[site] ??= { count: 0, bytes: 0 };
      w.count += each; w.bytes += each * s[6];
      if (kindOf(ref) === STR && s[5][0] > 12) g.text = s[5][2];
    }
    // A cache that levels off, or something made once, is not in every batch.
    const least = Math.max(3, this.repeats / 50);
    this.done = [...all.values()].filter(g => g.batches.every(n => n >= least)).sort((a, b) => b.bytes - a.bytes);
    return this.done;
  }
  grown() {
    const least = Math.max(3, this.repeats / 50);
    return this.r.grown.filter(Boolean).filter(([, a, b, c]) => b - a >= 2 * least && c - b >= 2 * least).sort((a, b) => b[3] - b[1] - a[3] + a[1])
      .reduce((all, [ref, a, b, c, site]) => {
        const path = this.path(ref), same = all.find(g => g.path === path);
        if (same) { same.n++; [a, b, c].forEach((x, i) => { same.sizes[i] += x; }); } else all.push({ n: 1, path, what: this.what(ref), sizes: [a, b, c], site });
        return all;
      }, []);
  }
  print(title, log, most = 6) {
    const groups = this.groups(), grown = this.grown(), n = 4 * this.repeats, rate = x => String(+(x / n).toFixed(x / n < 9.95 ? 2 : 0));
    if (!groups.length && !grown.length) { log(`\n${title}: nothing is left of every batch`); return; }
    log(`\n${title}: what is left of ${n} tracked repeats after a forced collection`);
    for (const g of groups.slice(0, most)) {
      log(`  ${rate(g.count)} a repeat, ${rate(g.bytes)} B a repeat`);
      log(`    held by  ${g.path}`);
      log(`    what     ${Object.entries(g.what).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([w, c]) => `${rate(c)} x ${w}`).join(', ')}${g.text ? `, such as ${quote(g.text)}` : ''}`);
      const sites = Object.entries(g.sites).sort((a, b) => b[1].bytes - a[1].bytes);
      sites.slice(0, 3).forEach(([s, c], i) => log(`    ${i ? '       ' : 'made at'}  ${s}${sites.length > 1 ? ` (${rate(c.count)} a repeat)` : ''}`));
    }
    if (groups.length > most) log(`  and ${groups.length - most} smaller groups, all of them with --json`);
    for (const g of grown.slice(0, 4)) log(`  ${g.n > 1 ? g.n + ' x ' : ''}${g.what} grew ${g.sizes.join(' -> ')} entries: ${g.path}${g.site ? '\n    grows at ' + this.siteOf(g.site) : ''}`);
  }
  // Documents that share this process: [state, window, objects, bytes, nodes, text units, number].
  frames() {
    return this.r.documents.filter(Boolean).map(([state, win, objects, bytes, nodes, text, number]) => ({ number, state: number === 0 ? 'the page' : ['open', 'removed', 'removed'][state], objects, bytes: bytes + 2 * text, nodes, path: this.steps.has(win) ? this.path(win) : '' }));
  }
}
