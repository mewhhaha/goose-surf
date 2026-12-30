// Moving between documents: windows that scripts open, their names, frames
// that come back with their page, referrers and places within a document.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';

// Two origins with the same pages, for as long as `run` takes.
const withSites = async run => {
  const page = (q, r) => {
    const u = new URL(q.url, 'http://x'), type = { '/text': 'text/plain', '/svg': 'image/svg+xml', '/sound': 'audio/wav', '/picture': 'image/png' }[u.pathname] ?? 'text/html';
    if (u.pathname === '/no-content') { r.writeHead(204); r.end(); return; }
    if (u.pathname === '/pending') return;
    if (u.pathname === '/delayed') { setTimeout(() => r.end('ok'), 150); return; }
    if (u.pathname === '/away') { r.writeHead(302, { Location: 'data:text/html,gone' }); r.end(); return; }
    r.writeHead(200, { 'Content-Type': type });
    r.end(u.pathname === '/text' ? 'a < b' :
      u.pathname === '/svg' ? '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="3000"><rect id="r" y="2000" width="50" height="50"/></svg>' :
      u.pathname === '/framed' ? '<!doctype html><iframe src="/one"></iframe>' :
      u.pathname === '/places' ? '<!doctype html><div style="height:2000px"></div><p id="t">here</p><div style="height:2000px"></div>' :
      `<!doctype html><title>${u.pathname}</title>${u.searchParams.get('html') ?? ''}`);
  };
  const servers = [createServer(page), createServer(page)];
  for (const s of servers) await new Promise(r => s.listen(0, '127.0.0.1', r));
  try { return await run(...servers.map(s => `http://127.0.0.1:${s.address().port}`)); }
  finally { for (const s of servers) { s.closeAllConnections(); s.close(); } }
};
const inPage = html => '/page?html=' + encodeURIComponent(html);

export const windowNames = ({ page }) => withSites(async (near, far) => {
  const name = () => page.evaluate(() => window.name);
  await page.goto(near + '/one');
  await page.evaluate(() => { window.name = 'kept'; });
  await page.goto(near + '/two');
  assert.equal(await name(), 'kept');
  // Another site learns nothing.
  await page.goto(far + '/one');
  assert.equal(await name(), '');
  // A frame keeps its name wherever it goes, and is found by the one it took.
  assert.deepEqual(await page.evaluate(async () => {
    const f = document.createElement('iframe'), loaded = () => new Promise(r => { f.onload = r; });
    f.name = 'first'; f.src = '/one'; document.body.append(f);
    await loaded();
    const before = f.contentWindow.name;
    f.contentWindow.name = 'second';
    const w = open('/two', 'second');
    await loaded();
    return [before, w === f.contentWindow, w.name, w.location.pathname, window.second === w];
  }), ['first', true, 'second', '/two', true]);
});

export const openedWindows = ({ page }) => withSites(async near => {
  await page.goto(near + '/one');
  assert.deepEqual(await page.evaluate(async () => {
    const wait = ms => new Promise(r => setTimeout(r, ms));
    const w = open('/two', 'mine'), seen = [];
    w.mark = 1;
    // The window of the empty document stays for the first page.
    await new Promise(r => w.addEventListener('load', () => { seen.push('load', w.location.pathname); r(); }));
    seen.push(w.mark, w.name, w.history.length);
    // Opening the name again adds a step to its history.
    await wait(20);
    const again = open('/three', 'mine') === w;
    while (w.location.pathname !== '/three' || w.document.readyState !== 'complete') await wait(5);
    seen.push(again, w.history.length);
    w.close();
    return seen;
  }), ['load', '/two', 1, 'mine', 1, true, 2]);
  // The page can reach a window that one of its frames opened, too.
  assert.deepEqual(await page.evaluate(async () => {
    const f = document.createElement('iframe');
    f.src = '/one'; document.body.append(f);
    await new Promise(r => { f.onload = r; });
    const w = f.contentWindow.open('/two');
    await new Promise(r => { w.onload = r; });
    const out = [w.location.pathname, w.opener === f.contentWindow, w.opener.top === window, new URL(w.document.referrer).pathname];
    w.close();
    return out;
  }), ['/two', true, true, '/one']);
});

export const outerOrigins = ({ page }) => withSites(async (near, far) => {
  await page.goto(near + '/one');
  const inner = `<script>onmessage=()=>parent.parent.postMessage([...location.ancestorOrigins],'*')</script>`;
  const outer = policy => `<iframe referrerpolicy="${policy}" src="${far + inPage(inner)}" onload="contentWindow.postMessage(1,'*')"></iframe>`;
  const ask = policy => page.evaluate(src => new Promise(r => {
    onmessage = e => r(e.data);
    const f = document.createElement('iframe'); f.src = src; document.body.append(f);
  }), far + inPage(outer(policy)));
  assert.deepEqual(await ask(''), [far, near]);
  assert.deepEqual(await ask('no-referrer'), ['null', near]);
  assert.deepEqual(await page.evaluate(() => {
    const f = document.createElement('iframe'); document.body.append(f);
    const l = f.contentWindow.location, before = l.ancestorOrigins, out = [before.length, before[0] === origin, before.contains(origin), before === l.ancestorOrigins];
    f.remove();
    return [...out, l.ancestorOrigins.length, location.ancestorOrigins.length];
  }), [1, true, true, true, 0, 0]);
  // Of a page around it that isn't its own, a frame may only change where it is.
  assert.deepEqual(await page.evaluate(src => new Promise(r => {
    onmessage = e => r(e.data);
    const f = document.createElement('iframe'); f.src = src; document.body.append(f);
  }), far + inPage(`<script>const t=f=>{try{f();return 'done'}catch(e){return e.name}};
    parent.postMessage([t(()=>parent.location.href),t(()=>parent.location.reload()),t(()=>parent.location.assign)],'*')</script>`)),
  ['SecurityError', 'SecurityError', 'SecurityError']);
});

export const framesComeBack = ({ page }) => withSites(async near => {
  await page.goto(near + '/framed');
  const at = () => page.evaluate(() => [frames[0].location.pathname, history.length]);
  await page.evaluate(() => new Promise(r => setTimeout(() => {
    document.querySelector('iframe').onload = r;
    frames[0].location.href = '/two';
  }, 20)));
  const before = await at();
  await page.goto(near + '/one');
  await page.goBack();
  assert.deepEqual([(await at())[0], before[0]], ['/two', '/two']);
  // One more step back is one within the frame.
  await page.evaluate(() => new Promise(r => { document.querySelector('iframe').onload = r; history.back(); }));
  assert.equal((await at())[0], '/one');
  // Loading the page again starts its frames as it says.
  await page.evaluate(() => new Promise(r => { document.querySelector('iframe').onload = r; history.forward(); }));
  assert.equal((await at())[0], '/two');
  await page.reload();
  assert.equal((await at())[0], '/one');
});

export const fragmentPlaces = ({ page }) => withSites(async near => {
  await page.goto(near + '/one');
  assert.deepEqual(await page.evaluate(async () => {
    document.body.innerHTML = '<div style="height:3000px"></div><p id="\ufffd">x</p><p id="t">y</p><div style="height:3000px"></div>';
    const out = [], target = () => document.querySelector(':target')?.id;
    // A byte that isn't UTF-8 becomes U+FFFD.
    location.hash = '#%FF'; out.push(target(), scrollY > 2000);
    location.hash = '#t';
    const t = document.getElementById('t'), other = document.implementation.createHTMLDocument();
    out.push(target());
    other.body.append(t); out.push(t.matches(':target'), other.querySelector(':target'));
    document.body.append(t); out.push(target());
    // The same place again is a step that popstate tells of, hashchange doesn't.
    await new Promise(r => setTimeout(r, 30));
    const seen = [];
    onpopstate = () => seen.push('popstate'); onhashchange = () => seen.push('hashchange');
    location.href = '#t';
    await new Promise(r => setTimeout(r, 30));
    out.push(seen.join());
    onpopstate = onhashchange = null;
    return out;
  }), ['\ufffd', true, 't', false, null, 't', 'popstate']);
  // Start is at the right in a document whose lines go from right to left.
  assert.deepEqual(await page.evaluate(() => {
    document.body.innerHTML = '<div id=s style="writing-mode:vertical-rl;width:100px;height:100px;overflow:hidden"><p style="width:300px;margin:0"></p><p id=u style="width:50px;margin:0"></p><p style="width:300px;margin:0"></p></div>';
    const s = document.getElementById('s');
    document.getElementById('u').scrollIntoView();
    const a = s.scrollLeft;
    document.getElementById('u').scrollIntoView({ block: 'end' });
    return [a, s.scrollLeft];
  }), [-300, -250]);
  // Every page around a frame scrolls to it. A place in a drawing is none to scroll to.
  assert.deepEqual(await page.evaluate(async () => {
    const out = [];
    for (const src of ['/svg#r', '/places#t']) {
      document.body.innerHTML = '<div style="height:3000px"></div><iframe style="display:block"></iframe><div style="height:3000px"></div>';
      scrollTo(0, 0);
      const f = document.querySelector('iframe');
      f.src = src;
      await new Promise(r => { f.onload = r; });
      await new Promise(r => setTimeout(r, 50));
      out.push(f.contentWindow.scrollY > 0, scrollY > 2000);
    }
    return out;
  }), [false, false, true, true]);
});

export const formsAndLinks = ({ page }) => withSites(async near => {
  await page.goto(near + '/one');
  // A link that a click on it follows takes the place of a form it sent, but
  // not if it only leads to a place in the page that is there.
  assert.deepEqual(await page.evaluate(async () => {
    const out = [];
    for (const href of ['/two', '#x']) {
      document.body.innerHTML = '<iframe name=there src=/one></iframe><form target=there action=/form></form><a target=there>go</a>';
      const f = document.querySelector('iframe'), a = document.querySelector('a');
      await new Promise(r => { f.onload = r; });
      a.href = href === '#x' ? '/one#x' : href;
      a.onclick = () => document.forms[0].submit();
      a.click();
      await new Promise(r => { f.onload = r; });
      out.push(f.contentWindow.location.pathname);
    }
    return out;
  }), ['/two', '/form']);
  // A script as the action of a form runs in the frame that it names.
  assert.deepEqual(await page.evaluate(async () => {
    document.body.innerHTML = '<iframe name=there></iframe><form target=there action="javascript:void(window.ran=1)"></form>';
    document.forms[0].submit();
    await new Promise(r => setTimeout(r, 50));
    return [frames.there.ran, window.ran];
  }), [1, undefined]);
});

export const plainDocuments = ({ page }) => withSites(async near => {
  await page.goto(near + '/one');
  assert.deepEqual(await page.evaluate(async () => {
    const out = [];
    for (const src of ['/text', '/sound']) {
      const f = document.createElement('iframe');
      f.src = src; document.body.append(f);
      await new Promise(r => { f.onload = r; });
      const d = f.contentDocument, n = d.body.firstChild;
      out.push([d.contentType, d.compatMode, d.body.childNodes.length, n.nodeName, n.controls ?? n.textContent]);
    }
    return out;
  }), [['text/plain', 'CSS1Compat', 1, 'PRE', 'a < b'], ['audio/wav', 'CSS1Compat', 1, 'VIDEO', true]]);
  // A server can't send a page on to an address that has no server.
  await assert.rejects(page.goto(near + '/away'), /ERR_UNSAFE_REDIRECT/);
});

export const documentReferrers = ({ page }) => withSites(async (near, far) => {
  await page.goto(near + '/one?q#f');
  assert.deepEqual(await page.evaluate(async far => {
    const out = {}, frame = async (set, how = {}) => {
      const f = Object.assign(document.createElement('iframe'), how);
      if (set) set(f);
      document.body.append(f);
      if (set) await new Promise(r => { f.onload = r; });
      return f.contentDocument.referrer.replace(origin, '');
    };
    out.empty = await frame();
    out.srcdoc = await frame(f => { f.srcdoc = 'x'; });
    out.page = await frame(f => { f.src = '/two'; });
    out.none = await frame(f => { f.src = '/two'; }, { referrerPolicy: 'no-referrer' });
    out.origin = await frame(f => { f.src = '/two'; }, { referrerPolicy: 'origin' });
    return out;
  }, far), { empty: '/one?q#f', srcdoc: '/', page: '/one?q', none: '', origin: '/' });
  // It is that of the entry again after going back to it.
  await page.evaluate(() => { location.href = '/two'; });
  await page.waitForURL('**/two');
  await page.evaluate(() => { location.href = '/three'; });
  await page.waitForURL('**/three');
  await page.goBack();
  assert.equal(await page.evaluate(() => document.referrer.replace(origin, '')), '/one?q');
});

export const quickSteps = ({ page }) => withSites(async near => {
  await page.goto(near + '/one');
  // Several calls at once: a page sees every step within a document.
  assert.deepEqual(await page.evaluate(async () => {
    for (const n of [1, 2, 3]) history.pushState(n, '', '#' + n);
    const seen = [], steps = n => new Promise(r => { onpopstate = e => { seen.push(e.state); if (!--n) r(); }; });
    let done = steps(2); history.back(); history.back(); await done;
    done = steps(2); history.forward(); history.back(); await done;
    onpopstate = null;
    return [seen, location.hash];
  }), [[2, 1, 2, 1], '#1']);
});

// A window that a click opened shows the text that its URL asks for, but not
// one that a script opened on its own.
export const textInOpenedWindows = ({ page }) => withSites(async near => {
  await page.goto(near + inPage(`<button onclick="show()">show</button><script>
    const seen = [], show = () => { const w = open('/places#:~:text=here'); w.onload = () => { seen.push(w.scrollY > 0); w.close(); }; };
    show();
  </script>`));
  await page.waitForFunction('seen.length === 1');
  await page.click('button');
  await page.waitForFunction('seen.length === 2');
  assert.deepEqual(await page.evaluate('seen'), [false, true]);
});
// A frame that goes doesn't keep the windows it opened from closing.
export const windowsOfRemovedFrames = ({ page }) => withSites(async (near, far) => {
  await page.goto(near + '/one');
  const before = page.context().pages().length;
  for (const url of ['', '/two', far + '/two']) {
    const closed = await page.evaluate(async url => {
      const f = document.createElement('iframe');
      document.body.append(f);
      const w = f.contentWindow.open(url);
      f.remove();
      await new Promise(r => setTimeout(r, 100));
      const open = !w.closed;
      w.close();
      return open && w.closed;
    }, url);
    assert.ok(closed, url);
  }
  for (let i = 0; i < 100 && page.context().pages().length > before; i++) await new Promise(r => setTimeout(r, 20));
  assert.equal(page.context().pages().length, before);
});
// What the browser's own scripts keep on objects stays out of a page's sight,
// also when it replaces built-in functions or puts proxies in their way.
export const hiddenInternals = ({ page }) => withSites(async near => {
  await page.goto(near + inPage('<iframe name="inner" src="/one"></iframe><input id="i"><div id="d"></div>'));
  assert.deepEqual(await page.evaluate(async () => {
    const known = new Set(Reflect.ownKeys(Symbol).map(k => Symbol[k])), seen = new Set(), reflect = Object.fromEntries(Reflect.ownKeys(Reflect).map(k => [k, Reflect[k]]));
    let busy = false;
    const note = (where, v) => {
      if (busy) return;
      busy = true;
      look(where, v);
      busy = false;
    };
    const look = (where, v) => {
      if (typeof v === 'symbol' && !known.has(v)) seen.add(where + ' ' + String(v));
      if (typeof v !== 'object' || !v || v instanceof Node) return;
      for (const o of [v, v.inner]) if (o && typeof o === 'object' && 'hostAsk' in o) seen.add(where + ' internals');
    };
    for (const C of [Map, WeakMap, Set, Array]) for (const m of ['get', 'set', 'has', 'add', 'delete', 'push', 'find', 'map', 'filter']) {
      const old = C.prototype[m];
      if (old) C.prototype[m] = function (...a) {
        const r = reflect.apply(old, this, a);
        for (let i = 0; i < a.length; i++) note(C.name + '.' + m, a[i]);
        note(C.name + '.' + m + ' result', r);
        return r;
      };
    }
    const traps = {};
    for (const t of ['get', 'set', 'has', 'defineProperty', 'deleteProperty', 'getOwnPropertyDescriptor']) traps[t] = (...a) => { note(t, a[1]); return reflect[t](...a); };
    const d = document.getElementById('d'), i = document.getElementById('i');
    for (const n of [d, i, document]) Object.setPrototypeOf(n, new Proxy(Object.getPrototypeOf(n), traps));
    d.addEventListener('click', () => {}); d.click(); i.focus(); i.value = 'x'; i.select(); d.attachShadow({ mode: 'closed' });
    const w = open('/two', 'other'), f = document.createElement('iframe');
    document.body.append(f); f.src = '/two'; open('/two', 'inner');
    await new Promise(r => { f.onload = r; });
    for (const o of [window, document, d, i, w, f.contentWindow, new Event('a'), new Response(''), new MessageChannel().port1, navigator, history, location])
      for (const k of Object.getOwnPropertySymbols(o)) note('own', k);
    try { structuredClone(new Proxy({}, traps)); } catch {}
    w.close();
    return [...seen];
  }), []);
});

// Reloading a lazy frame that has not loaded yet leaves its address waiting.
export const lazyFrameReload = async ({ page }) => {
  await page.route('**/*', r => r.fulfill({ contentType: 'text/html', body: new URL(r.request().url()).pathname === '/late' ? 'late' : '<!doctype html><iframe id=f hidden loading=lazy src=/late></iframe>' }));
  await page.goto('http://lazy.test/');
  assert.equal(await page.evaluate(async () => {
    f.contentWindow.location.reload();
    const loaded = new Promise(r => { f.onload = r; });
    f.hidden = false;
    await loaded;
    return f.contentWindow.location.pathname;
  }), '/late');
};

// Competing JavaScript and hyperlink/scripted frame navigations: a later
// cross-document navigation, reload, or stop supersedes queued javascript:
// URLs and planned form submissions, preserving replacement vs push semantics
// and post-navigation message delivery.
export const competingFrameNavigations = async ({ page }) => {
  const routes = {
    '/host': '<!doctype html><body>',
    '/initial': '<!doctype html><p>initial</p>',
    '/click': '<!doctype html><script>parent.postMessage("click", "*");</script>',
    '/slow-href': '<!doctype html><script>parent.postMessage("href", "*");</script>href',
    '/parent-mid': '<!doctype html><iframe src="/parent-child"></iframe>',
    '/parent-child': `<!doctype html><a target="_parent" onclick="parent.location='javascript:top.postMessage(\\'click-side\\',\\'*\\');\\'<script>top.postMessage(\\&quot;click-doc\\&quot;,\\&quot;*\\&quot;)<\\/script>\\''" href="/slow-href">go</a><script>onload=()=>document.querySelector('a').click();</script>`,
  };
  const server = createServer((req, res) => {
    const path = new URL(req.url, 'http://x').pathname;
    const body = routes[path];
    if (!body) { res.writeHead(404); res.end('missing'); return; }
    const send = () => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(body); };
    if (path === '/slow-href') setTimeout(send, 80);
    else send();
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await page.goto(base + '/host');
    const got = await page.evaluate(async () => {
      const wait = ms => new Promise(r => setTimeout(r, ms));
      const collect = async (setup, expected = 'href') => {
        const msgs = [];
        let received;
        const ready = new Promise(resolve => { received = resolve; });
        const onMsg = e => {
          msgs.push([e.data, e.origin === location.origin, e.source === frame?.contentWindow]);
          if (e.data === expected) received();
        };
        addEventListener('message', onMsg);
        document.body.innerHTML = '';
        let frame = null;
        try {
          frame = await setup();
          if (expected) await ready;
          // Keep listening for a second, stale completion.
          await wait(100);
          return { msgs, url: frame?.contentWindow?.location?.pathname ?? null, href: frame?.contentWindow?.location?.href ?? null };
        } finally {
          removeEventListener('message', onMsg);
        }
      };

      // 1. WPT navigating-across-documents/007.html: onclick javascript: URL vs href on initial blank iframe.
      const h0 = history.length;
      let loads007 = 0;
      const r007 = await collect(() => {
        document.body.innerHTML = `<iframe id=test name=test></iframe><a target=test onclick="document.getElementById('test').contentWindow.location='javascript:\\'abc<script>parent.postMessage(&quot;click&quot;,&quot;*&quot;)<\\/script>\\'';" href="/slow-href">Test</a>`;
        const f = document.getElementById('test');
        f.onload = () => loads007++;
        document.querySelector('a').click();
        return f;
      });
      const hAfter007 = history.length;

      // 2. Non-initial complete iframe: hyperlink cancels side-effect + string javascript: URL and pushes history.
      const hBeforeLoaded = history.length;
      const rLoaded = await collect(async () => {
        document.body.innerHTML = `<iframe id=test name=test src="/initial"></iframe><a target=test onclick="document.getElementById('test').contentWindow.location='javascript:parent.postMessage(\\'click-side\\',\\'*\\');\\'<script>parent.postMessage(\\&quot;click-doc\\&quot;,\\&quot;*\\&quot;)<\\/script>\\'';" href="/slow-href">Test</a>`;
        const f = document.getElementById('test');
        await new Promise(r => { f.onload = r; });
        document.querySelector('a').click();
        return f;
      });
      const hAfterLoaded = history.length;

      // 3. Competing javascript: URL vs location, src, srcdoc, stop, reload, and form submission.
      const jsBoth = `javascript:parent.postMessage('js-side','*');'<script>parent.postMessage("js-doc","*")<\\/script>'`;
      const rLoc = await collect(() => {
        const f = document.body.appendChild(document.createElement('iframe'));
        f.contentWindow.location = jsBoth;
        f.contentWindow.location = '/slow-href';
        return f;
      });
      const rSrc = await collect(() => {
        const f = document.body.appendChild(document.createElement('iframe'));
        f.contentWindow.location = jsBoth;
        f.src = '/slow-href';
        return f;
      });
      const rSrcdoc = await collect(() => {
        const f = document.body.appendChild(document.createElement('iframe'));
        f.contentWindow.location = jsBoth;
        f.srcdoc = '<script>parent.postMessage("srcdoc","*")<\/script>';
        return f;
      }, 'srcdoc');
      const rStop = await collect(() => {
        const f = document.body.appendChild(document.createElement('iframe'));
        f.contentWindow.location = jsBoth;
        f.contentWindow.stop();
        return f;
      }, null);
      let reloadLoads = 0;
      const rReload = await collect(async () => {
        const f = document.body.appendChild(document.createElement('iframe'));
        f.src = '/initial';
        await new Promise(r => { f.onload = r; });
        const loaded = new Promise(resolve => { f.onload = () => { reloadLoads++; resolve(); }; });
        f.contentWindow.location = jsBoth;
        f.contentWindow.location.reload();
        await loaded;
        return f;
      }, null);
      const rFormThenLoc = await collect(() => {
        document.body.innerHTML = '<iframe id=test name=test></iframe><form target=test action="/click"></form>';
        document.forms[0].submit();
        const f = document.getElementById('test');
        f.contentWindow.location = '/slow-href';
        return f;
      });
      const rSelfNavInitial = await collect(() => {
        const f = document.body.appendChild(document.createElement('iframe'));
        f.contentWindow.location = `javascript:location.href='/slow-href';'<script>parent.postMessage("bad","*")<\\/script>'`;
        return f;
      });
      const rSrcThenLoc = await collect(() => {
        const f = document.body.appendChild(document.createElement('iframe'));
        f.src = '/click';
        f.contentWindow.location = '/slow-href';
        return f;
      });

      // 4. Two javascript: URLs: first returning string drops second; undefined lets both run.
      const rDoubleStr = await collect(() => {
        const f = document.body.appendChild(document.createElement('iframe'));
        f.contentWindow.location = `javascript:parent.postMessage('js1-s','*');'<script>parent.postMessage("js1-d","*")<\\/script>'`;
        f.contentWindow.location = `javascript:parent.postMessage('js2-s','*');'<script>parent.postMessage("js2-d","*")<\\/script>'`;
        return f;
      }, 'js1-d');
      const rDoubleUndef = await collect(() => {
        const f = document.body.appendChild(document.createElement('iframe'));
        f.contentWindow.location = `javascript:parent.postMessage('u1','*');void 0`;
        f.contentWindow.location = `javascript:parent.postMessage('u2','*');void 0`;
        return f;
      }, 'u2');

      // 5. Fragment link and prevented navigate event do not drop queued javascript: URL.
      const rFrag = await collect(async () => {
        document.body.innerHTML = `<iframe id=test name=test src="/initial"></iframe><a target=test onclick="document.getElementById('test').contentWindow.location='javascript:parent.postMessage(\\'frag-js\\',\\'*\\');void 0'" href="/initial#part">go</a>`;
        const f = document.getElementById('test');
        await new Promise(r => { f.onload = r; });
        document.querySelector('a').click();
        return f;
      }, 'frag-js');
      const rPrevented = await collect(async () => {
        const f = document.body.appendChild(document.createElement('iframe'));
        f.src = '/initial';
        await new Promise(r => { f.onload = r; });
        f.contentWindow.navigation.addEventListener('navigate', e => e.preventDefault());
        f.contentWindow.location = `javascript:parent.postMessage('kept','*');void 0`;
        f.contentWindow.location = '/slow-href';
        return f;
      }, 'kept');

      // 6. _parent hyperlink supersedes parent javascript: URL and pushes history.
      const hBeforeParent = history.length;
      const rParent = await collect(() => {
        const f = document.body.appendChild(document.createElement('iframe'));
        f.src = '/parent-mid';
        return f;
      });
      const hAfterParent = history.length;

      return {
        r007: [r007.msgs, loads007, r007.url, hAfter007 - h0],
        rLoaded: [rLoaded.msgs, rLoaded.url, hAfterLoaded - hBeforeLoaded],
        rLoc: [rLoc.msgs.map(m => m[0]), rLoc.url],
        rSrc: [rSrc.msgs.map(m => m[0]), rSrc.url],
        rSrcdoc: [rSrcdoc.msgs.map(m => m[0]), rSrcdoc.href],
        rStop: [rStop.msgs, rStop.href],
        rReload: [rReload.msgs, reloadLoads, rReload.url],
        rFormThenLoc: [rFormThenLoc.msgs.map(m => m[0]), rFormThenLoc.url],
        rSelfNavInitial: [rSelfNavInitial.msgs.map(m => m[0]), rSelfNavInitial.url],
        rSrcThenLoc: [rSrcThenLoc.msgs.map(m => m[0]), rSrcThenLoc.url],
        rDoubleStr: rDoubleStr.msgs.map(m => m[0]),
        rDoubleUndef: rDoubleUndef.msgs.map(m => m[0]),
        rFrag: [rFrag.msgs.map(m => m[0]), rFrag.href.endsWith('/initial#part')],
        rPrevented: [rPrevented.msgs.map(m => m[0]), rPrevented.url],
        rParent: [rParent.msgs.map(m => m[0]), rParent.url, hAfterParent - hBeforeParent],
      };
    });
    assert.deepEqual(got, {
      r007: [[['href', true, true]], 1, '/slow-href', 0],
      rLoaded: [[['href', true, true]], '/slow-href', 1],
      rLoc: [['href'], '/slow-href'],
      rSrc: [['href'], '/slow-href'],
      rSrcdoc: [['srcdoc'], 'about:srcdoc'],
      rStop: [[], 'about:blank'],
      rReload: [[], 1, '/initial'],
      rFormThenLoc: [['href'], '/slow-href'],
      rSelfNavInitial: [['href'], '/slow-href'],
      rSrcThenLoc: [['href'], '/slow-href'],
      rDoubleStr: ['js1-s', 'js1-d'],
      rDoubleUndef: ['u1', 'u2'],
      rFrag: [['frag-js'], true],
      rPrevented: [['kept'], '/initial'],
      rParent: [['href'], '/slow-href', 1],
    });
  } finally {
    server.closeAllConnections();
    server.close();
  }
};

// A javascript: task takes all the URLs queued for that document together.
// A navigation started inside the task suppresses its string completion,
// but still lets the next script run before the response commits.
export const frameScriptBatch = ({page}) => withSites(async near => {
  await page.goto(near + '/host');
  const rows = await page.evaluate(async () => {
    const rows = [];
    for (const code of [
      'throw new Error("expected")', 'location.assign("/one")', 'location.replace("/two")',
      'window.stop()', 'document.open();document.close()', 'history.back()',
      'window.stop();"written"', 'document.open();document.close();"written"',
    ]) {
      const f = document.createElement('iframe');
      if (code === 'history.back()') f.src = '/initial';
      await new Promise(resolve => { f.onload = resolve; document.body.append(f); });
      const w = f.contentWindow;
      if (code === 'history.back()') w.history.pushState(null, '', '#part');
      window.calls = [];
      w.onerror = () => true;
      const loaded = new Promise(resolve => { f.onload = resolve; });
      w.location = 'javascript:parent.calls.push(1);' + code;
      w.location = 'javascript:void parent.calls.push(2)';
      if (code.startsWith('location.')) await loaded;
      else await new Promise(resolve => setTimeout(resolve, 80));
      rows.push([calls.join(), w.location.href.split('/').pop(), f.contentDocument.body.textContent]);
      f.remove();
    }
    return rows;
  });
  assert.deepEqual(rows, [
    ['1,2','about:blank',''], ['1,2','one',''], ['1,2','two',''],
    ['1,2','about:blank',''], ['1,2','about:blank',''], ['1,2','initial',''],
    ['1','about:blank','written'], ['1','about:blank','written'],
  ]);
});

// A synchronous replacement, stop, or removal wins over a network request
// made via the embedding frame before the child has a host context.
export const initialFrameTurns = ({page}) => withSites(async near => {
  await page.goto(near + '/host');
  const results = await page.evaluate(async () => {
    const rows = [], wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    for (const kind of ['srcdoc','blank','reload','stop','open','remove','microtask','timer']) {
      const f = document.body.appendChild(document.createElement('iframe'));
      const w = f.contentWindow;
      const loads = [];
      f.onload = () => loads.push(f.contentDocument.title);
      if (kind === 'microtask' || kind === 'timer') {
        f.src = '/pending';
        if (kind === 'microtask') await Promise.resolve();
        else await wait(0);
        const done = new Promise(resolve => f.addEventListener('load', resolve, {once:true}));
        w.location = '/winner';
        await done;
      } else {
        w.location = '/stale';
        if (kind === 'srcdoc') f.srcdoc = '<title>inline</title>';
        if (kind === 'blank') f.src = 'about:blank';
        if (kind === 'reload') w.location.reload();
        if (kind === 'stop') w.stop();
        if (kind === 'open') { w.document.open(); w.document.write('<title>new</title>'); w.document.close(); }
        if (kind === 'remove') f.remove();
      }
      await wait(100);
      rows.push([kind, loads, f.contentDocument?.title ?? null]);
      f.remove();
    }
    return rows;
  });
  assert.deepEqual(results, [
    ['srcdoc',['inline'],'inline'], ['blank',[''],''], ['reload',[''],''],
    ['stop',[],''], ['open',['new'],'new'], ['remove',[],null],
    ['microtask',['/winner'],'/winner'], ['timer',['/winner'],'/winner'],
  ]);
});

export const competingFormTargets = ({page}) => withSites(async near => {
  await page.goto(near + '/host');
  const rows = await page.evaluate(async () => {
    const rows = [];
    for (const kind of ['get','post','script','submitCancel','linkCancel','linkScript','navigateCancel','stop']) {
      document.body.innerHTML = '<iframe name=f src="/initial?"></iframe><form action="/initial?#part" target=f><button>send</button></form><a target=f href=/other>go</a>';
      const f = document.querySelector('iframe'), form = document.forms[0], a = document.links[0];
      await new Promise(resolve => { f.onload = resolve; });
      const w = f.contentWindow;
      window.calls = [];
      const queue = () => { w.location = 'javascript:void parent.calls.push(1)'; };
      const second = 'javascript:void parent.calls.push(2)';
      if (kind === 'navigateCancel') {
        w.navigation.onnavigate = e => { if (e.destination.url.endsWith('/other')) e.preventDefault(); };
        form.action = '/winner';
        a.onclick = () => form.submit();
        const loaded = new Promise(resolve => { f.onload = resolve; });
        a.click();
        await loaded;
      } else if (kind === 'stop') {
        form.submit();
        w.stop();
      } else if (kind.startsWith('link')) {
        a.onclick = e => { queue(); if (kind === 'linkCancel') e.preventDefault(); };
        if (kind === 'linkScript') a.href = second;
        a.click();
      } else {
        if (kind === 'script') form.action = second;
        if (kind === 'post') form.method = 'post';
        form.onsubmit = e => { queue(); if (kind === 'submitCancel') e.preventDefault(); };
        const loaded = new Promise(resolve => { f.onload = resolve; });
        form.querySelector('button').click();
        if (kind === 'post') await loaded;
      }
      await new Promise(resolve => setTimeout(resolve, 80));
      rows.push([kind, calls.join(), w.location.pathname + w.location.hash]);
    }
    return rows;
  });
  assert.deepEqual(rows, [
    ['get','','/initial#part'], ['post','','/initial#part'], ['script','1,2','/initial'],
    ['submitCancel','1','/initial'], ['linkCancel','1','/initial'], ['linkScript','1,2','/initial'],
    ['navigateCancel','','/winner'], ['stop','','/initial'],
  ]);
  // Only an accepted navigation can dispatch beforeunload or add history.
  const target = await page.evaluate(async () => {
    const events = [], before = history.length;
    navigation.onnavigate = e => {
      events.push([e.navigationType, e.userInitiated, e.sourceElement.id, e.formData?.get('q') ?? null]);
      e.preventDefault();
    };
    onbeforeunload = () => events.push('leaving');
    const d = document.querySelector('iframe').contentDocument;
    d.body.innerHTML = '<a href="/one" target=_top id=link>go</a><form target=_parent action=/two method=post><input name=q value=yes><button id=send>ok</button></form>';
    d.links[0].click();
    d.querySelector('button').click();
    await new Promise(resolve => setTimeout(resolve, 100));
    return [events, history.length - before];
  });
  assert.deepEqual(target, [[['push',false,'link',null],['push',false,'send','yes']],0]);
});

// A 204 leaves the old document active. Opening it later must not cancel
// new subrequests. An older canceled request must not clear a newer one.
export const canceledFrameRequests = ({ page }) => withSites(async near => {
  await page.goto(near + '/host');
  for (const initial of [true, false]) {
    const response = page.waitForResponse(near + '/no-content');
    await page.evaluate(async initial => {
      const f = document.createElement('iframe');
      if (!initial) f.src = '/initial';
      await new Promise(resolve => { f.onload = resolve; document.body.append(f); });
      f.contentWindow.location = '/no-content';
    }, initial);
    await response;
    assert.deepEqual(await page.evaluate(async () => {
      const f = document.querySelector('iframe'), w = f.contentWindow;
      await new Promise(resolve => setTimeout(resolve, 50));
      const result = w.fetch('/delayed').then(r => r.text(), () => 'aborted');
      w.document.open();
      w.document.write('<title>kept</title>');
      w.document.close();
      const row = [await result, f.contentDocument.title];
      f.remove();
      return row;
    }), ['ok','kept']);
  }
  assert.equal(await page.evaluate(async () => {
    const f = document.createElement('iframe');
    f.src = '/initial';
    await new Promise(resolve => { f.onload = resolve; document.body.append(f); });
    const w = f.contentWindow;
    w.location = '/pending';
    w.location = '/delayed';
    await new Promise(resolve => setTimeout(resolve, 50));
    w.document.open();
    w.document.write('<title>new</title>');
    w.document.close();
    await new Promise(resolve => setTimeout(resolve, 200));
    return f.contentDocument.title;
  }), 'new');
});

// A sandboxed child cannot cancel its parent's pending script via a link or
// a POST. A permitted remote POST must keep the method, body and initiator.
export const ancestorFrameTargets = ({ page }) => withSites(async (near, far) => {
  const links = '<a target=_parent href="/other">go</a><form action="/posted" method=post target=_top><input name=q value=yes><button>send</button></form>';
  await page.goto(near + inPage('<iframe sandbox="allow-scripts allow-same-origin allow-forms" src="/initial"></iframe>'));
  assert.deepEqual(await page.evaluate(async html => {
    const d = frames[0].document;
    d.body.innerHTML = html;
    const events = [];
    onbeforeunload = () => events.push('leaving');
    window.ran = false;
    location = 'javascript:void(window.ran=true)';
    d.links[0].click();
    d.querySelector('button').click();
    await new Promise(resolve => setTimeout(resolve, 100));
    return [window.ran, events];
  }, links), [true,[]]);

  await page.goto(near + inPage('<iframe src="' + far + inPage(links) + '"></iframe>'));
  const child = page.frames().find(f => f.url().startsWith(far));
  assert.equal(await child.evaluate(() => {
    try { return top.document.title; } catch (e) { return e.name; }
  }), 'SecurityError');
  const sent = page.waitForRequest(far + '/posted');
  await Promise.all([page.waitForURL(far + '/posted'), child.click('button')]);
  const request = await sent;
  assert.deepEqual([request.method(), request.postData(), new URL(request.headers().referer).origin], ['POST','q=yes',far]);
});

export const namedFormWindows = ({ page }) => withSites(async (near, far) => {
  await page.goto(near + '/host');
  const context = page.context(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const opened = context.waitForEvent('page');
  await page.evaluate(url => { window.other = open(url, 'result'); }, far + '/initial');
  const popup = await opened;
  try {
    await popup.waitForURL(far + '/initial');
    const sent = page.context().waitForEvent('request', r => r.url() === far + '/posted');
    await page.evaluate(url => {
      document.body.innerHTML = '<form method=post target=result><input name=q value=yes></form>';
      document.forms[0].action = url;
      document.forms[0].submit();
    }, far + '/posted');
    await popup.waitForURL(far + '/posted');
    const request = await sent;
    assert.deepEqual([request.method(), request.postData()], ['POST','q=yes']);
    await page.evaluate(() => other.close());
    await page.waitForFunction(() => other.closed);
    const reopened = context.waitForEvent('page');
    await page.evaluate(() => {
      document.forms[0].action = '/new';
      document.forms[0].submit();
    });
    const next = await reopened;
    try { await next.waitForURL(near + '/new'); }
    finally { await next.close(); }
    assert.deepEqual(errors, []);
  } finally { if (!popup.isClosed()) await popup.close(); }
});
