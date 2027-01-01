// Run with KS_HOST= or KS_HOST=out/ks-serve. Keep both origins on loopback.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

const deps = resolve(process.env.KITESURF_TEST_DEPS || 'examples');
const { chromium } = createRequire(deps + '/')('playwright-core');
const files = new Map(), servers = [], requests = [];
let near, far, unsafe, browser, host;
const serve = async (ports = [0]) => {
  const server = createServer((req, res) => {
    requests.push(req.url);
    const file = files.get(req.url);
    if (!file) return res.writeHead(404).end();
    const [body, headers, status = 200] = file;
    res.writeHead(status, { 'content-type':'text/html', 'origin-agent-cluster':'?0', ...headers });
    if (!Array.isArray(body)) return res.end(body);
    res.write(body[0]);
    setTimeout(() => res.end(body[1]), 100);
  });
  servers.push(server);
  for (const port of ports) {
    server.listen(port, '127.0.0.1');
    if (await once(server, 'listening').then(() => true, e => { if (e.code !== 'EADDRINUSE') throw e; })) break;
  }
  return 'http://127.0.0.1:' + server.address().port;
};
before(async () => {
  near = await serve();
  far = await serve();
  // Chromium reaches none of these, and this list lets the host connect to it.
  unsafe = await serve([6667, 6668, 6669, 10080]);
  files.set('/child', ['<!doctype html><title>child</title>']);
  files.set('/done', ['<!doctype html><title>done</title>']);
  const env = { ...process.env, KS_FIXTURE_ORIGINS:[near,far,unsafe].join(',') };
  const args = ['--port','0'];
  if (!env.KS_HOST) args.unshift('host/ks-serve.mjs');
  host = spawn(env.KS_HOST || process.execPath, args, {env, stdio:['ignore','pipe','inherit']});
  const [line] = await once(host.stdout, 'data');
  browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
});
after(async () => {
  await browser?.close();
  host?.kill();
  for (const server of servers) { server.closeAllConnections(); server.close(); }
});
async function open(t, html, headers = {}) {
  const page = await browser.contexts()[0].newPage();
  t.after(() => page.close());
  page.setDefaultTimeout(5000);
  const path = '/test-' + files.size;
  files.set(path, ['<!doctype html>' + html, headers]);
  await page.goto(near + path);
  return page;
}

test('frame and iframe owners, restricted window properties and parentage', async t => {
  files.set('/legacy', ['<!doctype html><frameset><frame src="/child"></frameset>']);
  const page = await open(t, `<iframe src="/legacy"></iframe><iframe src="${far}/child"></iframe>`);
  assert.deepEqual(await page.evaluate(() => {
    const [local, remote] = document.querySelectorAll('iframe'), w = remote.contentWindow;
    const denied = [];
    for (const key of ['document', 'frameElement', 'history', 'name', 'localStorage', 'alert']) {
      try { w[key]; } catch (e) { denied.push(e.name); }
    }
    try { w.location.href; } catch (e) { denied.push(e.name); }
    return [frameElement, frames[0].frameElement === local, frames[0][0].frameElement.localName,
      remote.contentDocument, w.parent === window, w.top === window, w.self === w, w.length, denied];
  }), [null,true,'frame',null,true,true,true,0,Array(7).fill('SecurityError')]);
  const child = page.frame({url:far + '/child'});
  assert.deepEqual(await child.evaluate(() => {
    let blocked;
    try { parent.document; } catch (e) { blocked = e.name; }
    return [frameElement, parent === top, parent.parent === top, blocked];
  }), [null,true,true,'SecurityError']);
});

test('sibling access follows all three effective domains and resets on navigation', async t => {
  const page = await open(t, `<iframe src="/child"></iframe><iframe src="${far}/child"></iframe>
    <iframe src="${far}/done"></iframe>`);
  const reader = page.frame({url:far + '/child'});
  const read = () => reader.evaluate(() => {
    const sibling = parent[0];
    try {
      const owner = sibling.frameElement;
      if (!owner) return null;
      let blocked;
      try { sibling.document; } catch (e) { blocked = e.name; }
      return [owner.localName, owner.contentWindow === sibling, owner === sibling.frameElement, blocked];
    } catch (e) { return e.name; }
  });
  assert.equal(await read(), 'SecurityError');
  assert.equal(await reader.evaluate(() => parent[2].frameElement), null);
  const assign = () => { document.domain = document.domain; };
  await reader.evaluate(assign);
  assert.equal(await read(), 'SecurityError');
  const sibling = page.frame({url:near + '/child'});
  await sibling.evaluate(assign);
  assert.equal(await read(), null);
  await page.evaluate(assign);
  assert.deepEqual(await read(), ['iframe',true,true,'SecurityError']);
  await sibling.goto(near + '/done');
  assert.equal(await read(), 'SecurityError');
});

test('allow and allowFullscreen reflect immediately and apply on navigation', async t => {
  const page = await open(t, `<iframe src="${far}/child"></iframe>`);
  const frame = page.frames()[1], enabled = () => frame.evaluate(() => document.fullscreenEnabled);
  assert.equal(await enabled(), false);
  assert.deepEqual(await page.evaluate(() => {
    const f = document.querySelector('iframe');
    const before = [f.allow, f.allowFullscreen];
    f.allowFullscreen = true;
    f.allow = "fullscreen 'none'";
    return [...before, f.hasAttribute('allowfullscreen'), f.getAttribute('allow')];
  }), ['',false,true,"fullscreen 'none'"]);
  await frame.goto(far + '/done');
  assert.equal(await enabled(), false);
  await page.evaluate(() => document.querySelector('iframe').removeAttribute('allow'));
  assert.equal(await enabled(), false);
  await frame.goto(far + '/child');
  assert.equal(await enabled(), true);
  await page.evaluate(() => { document.querySelector('iframe').allowFullscreen = false; });
  assert.equal(await enabled(), true);
  await frame.goto(far + '/done');
  assert.equal(await enabled(), false);
  const warning = page.waitForEvent('console', m => m.type() === 'warning' && /Unsupported iframe.*unknown-feature/.test(m.text()));
  await page.evaluate(() => { document.querySelector('iframe').allow = 'unknown-feature; fullscreen'; });
  await warning;
  await frame.goto(far + '/child');
  assert.equal(await enabled(), true);
});

test('a parent fullscreen header limits delegation, including on initial blank documents', async t => {
  const page = await open(t, `<iframe src="/child"></iframe><iframe allowfullscreen src="${far}/child"></iframe>`,
    { 'permissions-policy':'fullscreen=(self)' });
  assert.deepEqual(await Promise.all(page.frames().map(f => f.evaluate(() => document.fullscreenEnabled))), [true,true,false]);
  assert.equal(await page.evaluate(() => {
    const f = document.createElement('iframe');
    f.allow = "fullscreen 'none'";
    document.body.append(f);
    f.removeAttribute('allow');
    return f.contentDocument.fullscreenEnabled;
  }), false);
});

test('opaque sandbox inheritance keeps even an unsandboxed blank child separate', async t => {
  files.set('/opaque', ['<iframe src="about:blank"></iframe>', {'content-security-policy':'sandbox allow-scripts'}]);
  const page = await open(t, '<iframe src="/opaque"></iframe>');
  const outer = page.frame({url:near + '/opaque'}), blank = outer.childFrames()[0];
  assert.deepEqual(await outer.evaluate(() => [origin, frameElement, document.querySelector('iframe').contentDocument]), ['null',null,null]);
  assert.deepEqual(await blank.evaluate(() => {
    const errors = [];
    for (const read of [() => parent.document, () => parent.location.href, () => localStorage]) {
      try { read(); } catch (e) { errors.push(e.name); }
    }
    return [origin, frameElement, errors];
  }), ['null',null,Array(3).fill('SecurityError')]);
});

test('inline PDFs and denied frames settle once, with separate parent diagnostics', async t => {
  files.set('/denied', ['blocked', {'x-frame-options':'DENY'}]);
  files.set('/pdf', ['%PDF-1.4', {'content-type':'application/pdf'}]);
  const page = await open(t, '<body>');
  const messages = [];
  page.on('console', m => { if (m.type() === 'error' && /Refused to display/.test(m.text())) messages.push(m.text()); });
  for (const src of [near + '/pdf', far + '/denied']) {
    await page.setContent(`<script>window.loads = 0</script><iframe sandbox src="${src}" onload="loads++"></iframe>`);
    assert.equal(await page.evaluate(() => loads), 1);
    assert.equal(page.frames()[1].url(), 'chrome-error://chromewebdata/');
  }
  assert.equal(messages.length, 2);
  assert.match(messages[0], /PDF/);
  assert.match(messages[1], /X-Frame-Options/);
  await page.goto(near + '/done');
  assert.equal(page.frames().length, 1);
});

test('hidden sandboxed media runs a validated timeline and rejects invalid input', async t => {
  const clip = readFileSync(new URL('fixtures/film.mp4', import.meta.url));
  files.set('/film', [clip, {'content-type':'video/mp4'}]);
  files.set('/broken', [clip.subarray(0,100), {'content-type':'video/mp4'}]);
  files.set('/media', [`<video src="/film" autoplay onplay="parent.postMessage('play','*')"></video>
    <video src="/broken" autoplay onerror="parent.postMessage('error','*')"></video>`]);
  const page = await open(t, `<script>var events = []; onmessage = e => events.push(e.data)</script>
    <iframe hidden src="/media" sandbox="allow-scripts"></iframe>`);
  await page.waitForFunction(() => events.length === 2);
  assert.deepEqual(await page.evaluate(() => events.sort()), ['error','play']);
});

// Initiate the first navigation in a page script. A CDP evaluation may
// itself carry user activation, so it cannot prove the no-gesture case.
for (const cross of [false,true]) {
  let label = 'same-origin';
  if (cross) label = 'cross-origin';
  test(label + ' top navigation requires real activation when specified', async t => {
    let source = near;
    if (cross) source = far;
    files.set('/try', [`<button onclick="go()">navigate</button><script>
      function go() {
        try { top.location.href = '/done'; }
        catch (e) { parent.postMessage(e.name, '*'); }
      }
      onload = go;
    </script>`]);
    const start = requests.length;
    const page = await open(t, `<script>
        var result;
        onmessage = e => result = e.data;
        onbeforeunload = () => console.log('top leaving');
      </script>
      <iframe sandbox="allow-scripts allow-same-origin allow-top-navigation-by-user-activation" src="${source}/try"></iframe>`);
    await page.waitForFunction(() => window.result);
    assert.equal(await page.evaluate(() => result), 'SecurityError');
    assert.ok(!requests.slice(start).includes('/done'));
    const target = page.frame({url:source + '/try'});
    let unloads = 0;
    page.on('console', m => { if (m.text() === 'top leaving') unloads++; });
    await Promise.all([page.waitForURL(source + '/done'), target.click('button')]);
    assert.equal(unloads, 1);
    assert.equal(await page.title(), 'done');
  });

  test(label + ' unconditional top navigation wins over the activation token', async t => {
    let source = near;
    if (cross) source = far;
    files.set('/top', [`<script>onload = () => top.location.replace('/done')</script>`]);
    const page = await open(t, `<iframe sandbox="allow-scripts allow-same-origin allow-top-navigation allow-top-navigation-by-user-activation"
      src="${source}/top"></iframe>`);
    await page.waitForURL(source + '/done');
    assert.equal(await page.title(), 'done');
  });

  test(label + ' sandbox blocks intermediate ancestors and permits descendants', async t => {
    let source = near;
    if (cross) source = far;
    files.set('/outer', [`<iframe src="${source}/inner"></iframe>`]);
    files.set('/inner', [`<iframe src="/child"></iframe><script>
      onload = () => {
        try { parent.location.href = '/forbidden'; }
        catch (e) { top.postMessage(e.name, '*'); }
        frames[0].location.href = '/arrived';
      };
    </script>`]);
    files.set('/arrived', [`<script>top.postMessage('arrived','*')</script>`]);
    const page = await open(t, `<script>var messages = []; onmessage = e => messages.push(e.data)</script>
      <iframe sandbox="allow-scripts allow-same-origin allow-top-navigation" src="/outer"></iframe>`);
    await page.waitForFunction(() => messages.length === 2);
    assert.deepEqual(await page.evaluate(() => messages.sort()), ['SecurityError','arrived']);
    assert.ok(!requests.includes('/forbidden'));
  });
}

test('a gesture survives intersection of parent and child sandbox permissions', async t => {
  files.set('/middle', [`<iframe sandbox="allow-scripts allow-top-navigation-by-user-activation" src="${far}/button"></iframe>`]);
  files.set('/button', [`<button onclick="top.location.href='/done'">go</button>`]);
  const page = await open(t, `<iframe sandbox="allow-scripts allow-top-navigation" src="/middle"></iframe>`);
  const inner = page.frame({url:far + '/button'});
  await Promise.all([page.waitForURL(far + '/done'), inner.click('button')]);
});

test('a child cannot restore top navigation denied by a parent sandbox', async t => {
  files.set('/deny', [`<iframe sandbox="allow-scripts allow-top-navigation" src="${far}/blocked"></iframe>`]);
  files.set('/blocked', [`<script>
    try { top.location = '/forbidden'; }
    catch (e) { top.postMessage(e.name, '*'); }
  </script>`]);
  const page = await open(t, `<script>var result; onmessage = e => result = e.data</script>
    <iframe sandbox="allow-scripts" src="/deny"></iframe>`);
  await page.waitForFunction(() => window.result);
  assert.equal(await page.evaluate(() => result), 'SecurityError');
  assert.ok(!requests.includes('/forbidden'));
});

test('sandbox edits take effect on the next blank document', async t => {
  const page = await open(t, '<iframe sandbox="allow-scripts" src="/child"></iframe>');
  const child = page.frames()[1];
  assert.equal(await page.evaluate(() => {
    const f = document.querySelector('iframe');
    f.removeAttribute('sandbox');
    return f.contentDocument;
  }), null);
  await Promise.all([child.waitForURL('about:blank'), page.evaluate(() => { document.querySelector('iframe').src = 'about:blank'; })]);
  assert.equal(await page.evaluate(() => {
    const f = document.querySelector('iframe');
    f.sandbox = 'allow-scripts';
    return f.contentWindow.frameElement === f;
  }), true);
  await Promise.all([child.waitForURL(near + '/child'), page.evaluate(() => { document.querySelector('iframe').src = '/child'; })]);
  assert.equal(await page.evaluate(() => document.querySelector('iframe').contentDocument), null);
});

test('local sandbox rejects sibling, hash and reload navigation before unload', async t => {
  files.set('/local', [`<script>
    const results = [];
    for (const action of [() => top.location.hash = 'no', () => top.location.reload(),
        () => parent.frames[0].location.replace('/forbidden')]) {
      try { action(); } catch (e) { results.push(e.name); }
    }
    parent.postMessage(results, '*');
  </script>`]);
  const page = await open(t, `<script>
      var result, unloaded = false;
      onbeforeunload = () => { unloaded = true; };
      onmessage = e => result = e.data;
    </script><iframe src="/child"></iframe><iframe sandbox="allow-same-origin allow-scripts" src="/local"></iframe>`);
  await page.waitForFunction(() => window.result);
  assert.deepEqual(await page.evaluate(() => [result,unloaded,location.hash]), [Array(3).fill('SecurityError'),false,'']);
  assert.ok(!requests.includes('/forbidden'));
});

test('origin-keyed documents ignore domain changes', async t => {
  files.set('/keyed', ['<title>keyed</title>', {'origin-agent-cluster':'?1'}]);
  const page = await open(t, '<iframe src="/keyed"></iframe>', {'origin-agent-cluster':'?1'});
  assert.deepEqual(await page.evaluate(() => {
    const f = document.querySelector('iframe'), doc = f.contentDocument;
    document.domain = document.domain;
    return [originAgentCluster, doc === f.contentDocument, f.contentWindow.frameElement === f];
  }), [true,true,true]);
});

test('opted-in nested SVG access follows the container domain, not the top caller', async t => {
  files.set('/svg', ['<svg xmlns="http://www.w3.org/2000/svg"></svg>', {'content-type':'image/svg+xml'}]);
  files.set('/container', ['<iframe src="/svg"></iframe>']);
  const page = await open(t, '<iframe src="/container"></iframe>');
  assert.deepEqual(await page.evaluate(() => {
    const outer = document.querySelector('iframe'), container = outer.contentDocument;
    const inner = container.querySelector('iframe'), svg = inner.getSVGDocument();
    document.domain = document.domain;
    const first = [originAgentCluster, outer.contentDocument === null, inner.getSVGDocument() === svg];
    svg.domain = svg.domain;
    const second = inner.getSVGDocument() === null;
    container.domain = container.domain;
    return [...first, second, outer.contentDocument === container, inner.contentDocument === svg];
  }), [false,true,true,true,true,true]);
});

test('a remote hidden frame honors explicit playback denial', async t => {
  files.set('/no-play', [`<video></video><script>
    document.querySelector('video').play().catch(e => parent.postMessage(e.name, '*'));
  </script>`]);
  const page = await open(t, `<script>var result; onmessage = e => result = e.data</script>
    <iframe hidden src="${far}/no-play" allow="media-playback-while-not-visible 'none'"></iframe>`);
  await page.waitForFunction(() => window.result);
  assert.equal(await page.evaluate(() => result), 'NotAllowedError');
});

test('top navigation permission does not permit remote sibling navigation', async t => {
  files.set('/sibling', [`<script>
    try { parent[0].location.href = '/forbidden'; }
    catch (e) { parent.postMessage(e.name, '*'); }
  </script>`]);
  const page = await open(t, `<script>var result; onmessage = e => result = e.data</script>
    <iframe src="/child"></iframe>
    <iframe sandbox="allow-scripts allow-top-navigation" src="${far}/sibling"></iframe>`);
  await page.waitForFunction(() => window.result);
  assert.equal(await page.evaluate(() => result), 'SecurityError');
  assert.equal(page.frames()[1].url(), near + '/child');
  assert.ok(!requests.includes('/forbidden'));
});

test('matching document.domain does not expose a foreign listener target or channel factory', async t => {
  files.set('/incumbent', [`<script>
    document.domain = document.domain;
    window.createBroadcastChannel = name => new BroadcastChannel(name);
    onmessage = () => parent.postMessage(document.domain, '*');
  </script>`]);
  const page = await open(t, `<script>document.domain = document.domain</script>
    <iframe src="${far}/incumbent"></iframe>`);
  const result = await page.evaluate(async () => {
    const child = frames[0];
    const reply = new Promise(resolve => {
      onmessage = e => resolve([e.source === child, e.origin, e.data === document.domain]);
    });
    child.postMessage('ping', '*');
    const denied = [];
    for (const key of ['document', 'createBroadcastChannel', 'BroadcastChannel']) {
      try { void child[key]; } catch (e) { denied.push(e.name); }
    }
    return [await reply, denied];
  });
  assert.deepEqual(result, [[true, far, true], Array(3).fill('SecurityError')]);
});

test('an opaque response is kept from a page only when it says something', async t => {
  const types = ['text/html', 'text/plain', 'application/json'], bodies = ['', ' \n', '<html>x', '{"a":1}'];
  for (const [i, type] of types.entries()) for (const [j, body] of bodies.entries()) files.set(`/orb-${i}-${j}`, [body, { 'content-type':type }]);
  files.set('/orb-nosniff', ['', { 'x-content-type-options':'nosniff' }]);
  const page = await open(t, '');
  const ask = path => page.evaluate(url => fetch(url, { mode:'no-cors' }).then(r => r.type, () => 'blocked'), far + path);
  for (const i of types.keys()) for (const j of bodies.keys()) assert.equal(await ask(`/orb-${i}-${j}`), j < 2 ? 'opaque' : 'blocked', `${types[i]} ${bodies[j]}`);
  assert.equal(await ask('/orb-nosniff'), 'blocked');
  // A blank start is no answer while there is more to come.
  for (const [i, type] of types.entries()) {
    files.set(`/orb-late-${i}`, [[' '.repeat(2000), bodies[3]], { 'content-type':type }]);
    assert.equal(await ask(`/orb-late-${i}`), 'blocked', type);
    assert.equal(await page.evaluate(url => new Promise(done => {
      const script = document.head.appendChild(document.createElement('script'));
      script.onload = () => done('loaded'); script.onerror = () => done('blocked'); script.src = url;
    }), far + `/orb-late-${i}`), 'blocked', type);
  }
});

test('nothing loads from an unsafe port', async t => {
  files.set('/unsafe', ['<title>unsafe</title>', { 'access-control-allow-origin':'*' }]);
  const page = await open(t, '<title>own</title>');
  requests.length = 0;
  assert.deepEqual(await page.evaluate(url => {
    const element = (name, set) => new Promise(done => {
      const e = document.createElement(name);
      e.onload = () => done('loaded'); e.onerror = () => done('blocked');
      set(e); document.body.append(e);
    });
    return Promise.all([fetch(url, { mode:'no-cors' }).then(() => 'loaded', () => 'blocked'),
      element('script', e => { e.src = url; }), element('script', e => { e.type = 'module'; e.src = url; }),
      element('img', e => { e.src = url; }), element('link', e => { e.rel = 'stylesheet'; e.href = url; })]);
  }, unsafe + '/unsafe'), Array(5).fill('blocked'));
  // A frame ends its load with an error page of an origin of its own.
  assert.equal(await page.evaluate(url => new Promise(done => {
    const frame = document.createElement('iframe');
    frame.onload = () => done(frame.contentDocument);
    frame.src = url; document.body.append(frame);
  }), unsafe + '/unsafe'), null);
  await assert.rejects(page.goto(unsafe + '/unsafe'), /net::ERR_UNSAFE_PORT/);
  files.set('/moved', [' ', { location:unsafe + '/unsafe' }, 302]);
  await assert.rejects(page.goto(near + '/moved'), /net::ERR_UNSAFE_PORT/);
  // Nor can a page go there itself.
  await page.evaluate(url => { location.href = url; }, unsafe + '/unsafe');
  await delay(300);
  assert.notEqual(await page.title(), 'unsafe');
  assert.deepEqual(requests.filter(path => path === '/unsafe'), []);
});
