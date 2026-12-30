// Runs inside the page. The runner evaluates this file once per document and
// then calls __scaling.sample(). Keep it free of anything a case could time.
(() => {
  // Surroundings that have nothing to do with the case. Each one is applied to
  // the document once per sample, before the case's own setup.
  const surroundings = {
    // 2000 ordinary elements after the case's root.
    elements(root) {
      const box = document.createElement('section');
      box.innerHTML = '<div class="bg-row"><span class="bg-a">one</span> <b>two</b></div>'.repeat(700);
      document.body.append(box);
    },
    // 1000 style rules that match nothing in the case.
    rules() {
      const style = document.createElement('style');
      let text = '';
      for (let i = 0; i < 250; i++)
        text += `.bg-${i}{color:red}.bg-${i} .x{width:1px}#bg-${i}>p{top:0}section.bg-${i}:hover{left:0}`;
      style.textContent = text;
      document.head.append(style);
    },
    // The case's root sits 60 elements deep.
    deep(root) {
      let at = document.body;
      for (let i = 0; i < 60; i++) at = at.appendChild(document.createElement('div'));
      at.append(root);
    },
    // Somebody watches the whole document.
    observer() {
      const o = new MutationObserver(() => {});
      o.observe(document, {subtree: true, childList: true, attributes: true, characterData: true});
      return () => o.disconnect();
    },
    // 300 custom properties inherited by everything.
    vars() {
      const style = document.createElement('style');
      style.textContent = ':root{' + Array.from({length: 300}, (_, i) => `--bg${i}:${i}px`).join(';') + '}';
      document.head.append(style);
    },
    // 200k live objects, for costs that follow the size of the heap.
    heap() {
      globalThis.__heap = Array.from({length: 200000}, (_, i) => ({i}));
      return () => { delete globalThis.__heap; };
    },
    // Same page without a doctype. The runner navigates; nothing to do here.
    quirks() {},
  };

  const helpers = {
    // n children of `parent`, each <tag class="item" id="i0">text 0</tag>
    fill(parent, n, tag = 'div', text = i => 'text ' + i) {
      const f = document.createDocumentFragment(), out = [];
      for (let i = 0; i < n; i++) {
        const e = document.createElement(tag);
        e.className = 'item';
        e.id = 'i' + i;
        e.textContent = text(i);
        f.append(e);
        out.push(e);
      }
      parent.append(f);
      return out;
    },
    style(root, text) {
      const s = document.createElement('style');
      s.textContent = text;
      root.append(s);
      return s;
    },
    flush: root => root.getBoundingClientRect().height,
    task: () => new Promise(r => { const c = new MessageChannel(); c.port1.onmessage = () => { c.port1.close(); r(); }; c.port2.postMessage(0); }),
    frame: () => new Promise(r => requestAnimationFrame(r)),
    words: n => Array.from({length: n}, (_, i) => ['lorem', 'ipsum', 'dolor', 'sit', 'amet', 'consectetur'][i % 6]).join(' '),
  };

  // Mean time of c.run over enough fresh setups to fill `budget` ms.
  async function sample(c, {n, variant, budget, wall}) {
    const own = c.vary?.[variant];
    document.head.textContent = '';
    document.body.textContent = '';
    const root = document.createElement('div');
    root.id = 'root';
    document.body.append(root);
    const undo = !own && variant ? surroundings[variant](root) : null;
    const start = performance.now();
    let total = 0, count = 0, slowest = 0;
    try {
      do {
        root.textContent = '';
        root.removeAttribute('style');
        root.removeAttribute('class');
        let s = c.setup ? c.setup(n, root, helpers, c.args) : undefined;
        if (s && typeof s.then === 'function') s = await s;
        if (own) own(s, n, root, helpers);
        helpers.flush(document.body);
        const t0 = performance.now();
        let v = c.run(s, n, root, helpers, c.args);
        if (v && typeof v.then === 'function') v = await v;
        const took = performance.now() - t0;
        total += took;
        slowest = Math.max(slowest, took);
        count++;
        const want = typeof c.expect === 'function' ? c.expect(n, s, c.args) : c.expect;
        const good = c.check ? c.check(v, n, s, c.args) : Object.is(v, want);
        if (c.end) await c.end(s);
        if (good !== true) {
          let got;
          try { got = JSON.stringify(v); } catch { got = String(v); }
          return {bad: `got ${String(got).slice(0, 160)}` + (c.check ? '' : `, want ${String(JSON.stringify(want)).slice(0, 80)}`)};
        }
      } while (total < budget && count < 2000 && performance.now() - start < wall);
    } catch (e) {
      return {bad: String(e?.stack || e).slice(0, 300)};
    } finally {
      undo?.();
    }
    return {ms: total / count, count, slowest, all: performance.now() - start};
  }

  globalThis.__scaling = {sample, helpers};
})();
