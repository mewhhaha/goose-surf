// Page tests about what a page can measure of itself: paints, moved boxes,
// input, long tasks and what it loaded.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';

// Serves `files` (path to [type, body, headers]) and calls `run` with the
// server's port and the headers of what was asked.
const served = async (files, run) => {
  const asked = [];
  const server = createServer((q, r) => {
    const path = new URL(q.url, 'http://x').pathname, found = files[path], [type, body, headers] = typeof found === 'function' ? found(q) : found ?? [];
    asked.push([path, q.headers]);
    r.writeHead(type === 'move' ? 302 : type ? 200 : 404, { 'content-type': type ?? 'text/plain', ...headers });
    r.end(body);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  try { return await run(server.address().port, asked); } finally { server.closeAllConnections(); server.close(); }
};
// Collects the entries of some types in the page as window.seen.
const watching = types => `<script>
  seen = [];
  for (const type of ${JSON.stringify(types)}) new PerformanceObserver(l => seen.push(...l.getEntries())).observe({ type, buffered: true, durationThreshold: 16 });
  told = async (ok, what) => { for (const end = performance.now() + 5000; ;) { const e = seen.find(ok); if (e) return e; if (performance.now() > end) throw new Error('no ' + what); await new Promise(r => setTimeout(r, 10)); } };
  wait = () => { busy(80); document.body.append('drawn'); };
  busy = ms => { for (const end = performance.now() + ms; performance.now() < end;); };
</script>`;
const svg = (w, h, color) => 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="${color}"/></svg>`);

// The first paints, the largest element and the elements that a page names.
export const paintTimes = ({ page }) => served({
  '/': ['text/html', `<!doctype html><style>body { margin: 0; font: 20px/30px monospace } img { display: block }</style>${watching(['paint', 'largest-contentful-paint', 'element'])}
    <p id=small elementtiming=words>some words</p><script>
    vague = () => { const i = new Image(300, 200); i.src = '/vague.svg'; document.body.append(i); return i.decode(); };
    late = () => { const i = new Image(200, 150); i.id = 'big'; i.setAttribute('elementtiming', 'picture'); i.src = '/big.svg'; document.body.append(i); return i.decode(); };
    </script>`],
  '/vague.svg': ['image/svg+xml', decodeURIComponent(svg(300, 200, 'teal').slice(19))],
  '/big.svg': ['image/svg+xml', decodeURIComponent(svg(200, 150, 'teal').slice(19)) + ' '.repeat(200)], // enough bytes to be more than a placeholder
}, async port => {
  await page.goto(`http://127.0.0.1:${port}/`);
  const got = await page.evaluate(async () => {
    const first = await told(e => e.name === 'first-paint', 'first paint'), text = await told(e => e.name === 'first-contentful-paint', 'first contentful paint');
    const words = await told(e => e.identifier === 'words', 'words'), before = await told(e => e.entryType === 'largest-contentful-paint', 'largest paint');
    await vague();
    await late();
    const picture = await told(e => e.identifier === 'picture', 'picture'), after = await told(e => e.entryType === 'largest-contentful-paint' && e.id === 'big', 'larger paint');
    const r = picture.intersectionRect;
    return [first.startTime <= text.startTime, words.name, words.element === small, before.element === small, picture.name, new URL(picture.url).pathname, [r.x, r.width, r.height], picture.naturalWidth,
      after.size, after.startTime > before.startTime, after.loadTime > 0 && after.loadTime <= after.renderTime];
  });
  assert.deepEqual(got, [true, 'text-paint', true, true, 'image-paint', '/big.svg', [0, 200, 150], 200, 30000, true, true]);
});

// Boxes that move on their own count, those that a page places anew by a
// transform don't, and neither does what follows a click.
export const movedBoxes = async ({ page }) => {
  await page.setContent(`<!doctype html><style>body { margin: 0 } div { width: 500px; height: 100px; background: teal }</style>${watching(['layout-shift'])}
    <button id=b style="position: absolute; left: 800px" onclick="a.style.marginTop = '300px'">move</button><div id=a></div>`);
  const frames = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 20)))));
  await frames();
  await page.waitForTimeout(550); // a view that was just sized counts as input
  await page.evaluate(() => { a.style.marginTop = '200px'; });
  const e = await page.evaluate(async () => { const e = await told(() => true, 'shift'), s = e.sources.find(s => s.node === document.body); return [e.value, e.hadRecentInput, s.previousRect.y, s.currentRect.y]; });
  // The body moves too and holds the box: the part of the view that both were and are in (1280 by
  // 200), times how far they went.
  assert.ok(Math.abs(e[0] - 200 / 720 * 200 / 1280) < 1e-6, e[0]);
  assert.deepEqual(e.slice(1), [false, 0, 200]);
  await page.evaluate(() => { a.style.transform = 'translateY(50px)'; });
  await frames();
  assert.equal(await page.evaluate(() => seen.length), 1);
  await page.click('#b');
  await page.evaluate(() => told(e => e.hadRecentInput, 'shift after a click'));
};

// Slow handlers are told with the interaction that they belong to.
export const timedInput = async ({ page }) => {
  await page.setContent(`<!doctype html>${watching(['event', 'first-input'])}<button id=b>go</button><input id=i>`);
  await page.evaluate(() => { b.onclick = () => busy(60); i.onkeydown = () => busy(60); });
  await page.click('#b');
  await page.focus('#i');
  await page.keyboard.press('a');
  const got = await page.evaluate(async () => {
    const first = await told(e => e.entryType === 'first-input', 'first input'), click = await told(e => e.entryType === 'event' && e.name === 'click', 'click'), key = await told(e => e.entryType === 'event' && e.name === 'keydown', 'key');
    return [first.name, click.target === b, click.duration >= 56, click.duration % 8, click.processingEnd - click.processingStart >= 59, click.processingStart >= click.startTime,
      click.interactionId > 0, key.interactionId > click.interactionId, performance.eventCounts.get('click'), performance.eventCounts.get('keydown'), performance.interactionCount];
  });
  assert.deepEqual(got, ['pointerdown', true, true, 0, true, true, true, true, 1, 1, 2]);
};

// Long tasks are told to every frame of the page, and a long frame says which
// scripts took so long.
export const longWork = ({ page }) => served({
  '/': ['text/html', `<!doctype html>${watching(['longtask', 'long-animation-frame'])}<iframe id=f name=inner src="/frame"></iframe>`],
  '/frame': ['text/html', '<!doctype html><script src="/work.js"></script>'],
  '/work.js': ['text/javascript', '\nfunction slow() { for (const end = performance.now() + 70; performance.now() < end;); }'],
}, async port => {
  await page.goto(`http://127.0.0.1:${port}/`);
  const got = await page.evaluate(async () => {
    await new Promise(r => setTimeout(r, 50));
    setTimeout(wait);
    const own = await told(e => e.entryType === 'longtask' && e.name === 'self' && e.duration >= 80, 'long task');
    const frame = await told(e => e.scripts?.some(s => s.sourceFunctionName === 'wait'), 'long frame'), s = frame.scripts.find(s => s.sourceFunctionName === 'wait');
    f.contentWindow.requestAnimationFrame(f.contentWindow.slow);
    const inner = await told(e => e.name === 'same-origin-descendant' && e.duration >= 70, 'long task of the frame'), [by] = inner.attribution;
    const drawn = await told(e => e.scripts?.some(s => s.sourceFunctionName === 'slow'), 'long frame of the frame'), slow = drawn.scripts.find(s => s.sourceFunctionName === 'slow');
    return [own.attribution[0].containerType, Number.isInteger(own.duration), s.invoker, s.invokerType, s.duration >= 80, s.windowAttribution, frame.blockingDuration >= 30, frame.renderStart > 0,
      by.containerType, by.containerId, by.containerName, by.containerSrc, slow.invoker, new URL(slow.sourceURL).pathname, slow.windowAttribution, slow.window === f.contentWindow];
  });
  assert.deepEqual(got, ['window', true, 'TimerHandler:setTimeout', 'user-callback', true, 'self', true, true,
    'iframe', 'f', 'inner', '/frame', 'FrameRequestCallback', '/work.js', 'descendant', true]);
});

// What a page loaded: by whom, how much, and what other sites let it know.
export const loadedFiles = ({ browser }) => served({
  '/': ['text/html', `<!doctype html><head><link rel=stylesheet href="/a.css"><script src="/a.js"></script><script src="/b.js" async></script></head>
    <body><iframe src="/in.html"></iframe><script>const i = document.createElement('input'); i.type = 'image'; i.src = '/i.svg'; loaded = new Promise(r => { i.onload = r; }); document.body.append(i);</script>`],
  '/a.css': ['text/css', '@import "/in.css"; body { color: red }'], '/in.css': ['text/css', 'p { color: red }'],
  '/a.js': ['text/javascript', '// é', { 'cache-control': 'max-age=60' }], '/b.js': ['text/javascript', ''], '/in.html': ['text/html', 'inside'],
  '/i.svg': ['image/svg+xml', decodeURIComponent(svg(20, 10, 'teal').slice(19))],
  '/moved': ['move', '', { location: '/in.css' }],
  '/shut': ['text/plain', 'shut', { 'access-control-allow-origin': '*' }], '/open': ['text/plain', 'open', { 'access-control-allow-origin': '*', 'timing-allow-origin': '*' }],
}, async port => {
  const context = await browser.newContext(), page = await context.newPage(); // one with nothing set that turns the cache off
  await page.goto(`http://127.0.0.1:${port}/`);
  const got = await page.evaluate(async port => {
    await loaded;
    const of = (path, n = 0) => performance.getEntriesByType('resource').filter(e => e.name.endsWith(path))[n];
    const sizes = e => [e.transferSize, e.encodedBodySize, e.decodedBodySize, e.responseStatus, e.contentType];
    const all = ['/a.css', '/in.css', '/a.js', '/b.js', '/in.html', '/i.svg'].map(p => [p, of(p).initiatorType, of(p).renderBlockingStatus]);
    const a = sizes(of('/a.js')), order = (e => e.startTime <= e.fetchStart && e.fetchStart <= e.requestStart && e.requestStart <= e.responseStart && e.responseStart <= e.responseEnd && e.requestStart > 0)(of('/a.js'));
    await (await fetch('/a.js')).text();
    const get = async u => { const n = performance.getEntriesByName(u).length; await (await fetch(u)).text(); while (performance.getEntriesByName(u).length === n) await new Promise(r => setTimeout(r, 5)); return performance.getEntriesByName(u)[n]; };
    const moved = await get(location.origin + '/moved'), shut = await get(`http://localhost:${port}/shut`), open = await get(`http://localhost:${port}/open`);
    const again = of('/a.js', 1);
    return [all, a, order, [again.initiatorType, again.deliveryType, again.transferSize, again.encodedBodySize], [moved.redirectStart === moved.startTime, moved.redirectEnd >= moved.redirectStart && moved.redirectEnd <= moved.fetchStart, moved.encodedBodySize],
      [shut.requestStart, shut.transferSize], [open.requestStart > 0, open.transferSize]];
  }, port);
  const wanted = [[['/a.css', 'link', 'blocking'], ['/in.css', 'css', 'blocking'], ['/a.js', 'script', 'blocking'], ['/b.js', 'script', 'non-blocking'], ['/in.html', 'iframe', 'non-blocking'], ['/i.svg', 'input', 'non-blocking']],
    [305, 5, 5, 200, 'text/javascript'], true, ['fetch', 'cache', 0, 5], [true, true, 16], [0, 0], [true, 304]];
  for (let i = 0; i < wanted.length; i++) assert.deepEqual(got[i], wanted[i], JSON.stringify(got[i]));
  await context.close();
});

// A stream of events comes back by itself and says where it was.
export const eventStreams = ({ page }) => {
  let n = 0;
  return served({
    '/': ['text/html', '<!doctype html>'],
    '/stream': () => ['text/event-stream', ++n === 1 ? '\ufeffretry: 20\nid: é1\ndata: one\n\nid: lost\ndata: cut off' : 'data: two\n\n', { 'cache-control': 'max-age=60' }],
  }, async (port, asked) => {
    await page.goto(`http://127.0.0.1:${port}/`);
    const got = await page.evaluate(() => new Promise(r => {
      const l = [], s = new EventSource('/stream');
      s.onopen = () => l.push('open'); s.onerror = () => l.push('error ' + s.readyState);
      s.onmessage = e => { l.push([e.data, e.lastEventId]); if (e.data === 'two') { s.close(); r(l); } };
    }));
    assert.deepEqual(got, ['open', ['one', 'é1'], 'error 0', 'open', ['two', 'é1']]);
    const again = asked.filter(a => a[0] === '/stream')[1][1];
    assert.deepEqual([Buffer.from(again['last-event-id'], 'latin1').toString(), again.accept], ['é1', 'text/event-stream']);
    const refused = await page.evaluate(() => { try { new EventSource('http://a:b/'); } catch (e) { return e.name; } });
    assert.equal(refused, 'SyntaxError');
  });
};

// Elements in a shadow tree hear once that the pointer came.
export const shadowHover = async ({ page }) => {
  await page.setContent(`<!doctype html><style>body { margin: 0 }</style><div id=h></div><script>
    l = [];
    h.attachShadow({ mode: 'open' }).innerHTML = '<p style="margin:0;height:100px"><b style="display:block;height:50px">x</b></p>';
    for (const n of h.shadowRoot.querySelectorAll('p, b')) for (const t of ['pointerover', 'pointerout', 'mouseenter', 'mouseleave']) n.addEventListener(t, e => { if (e.target === n) l.push(n.localName + ' ' + t); });
  </script>`);
  await page.mouse.move(20, 20);
  await page.mouse.move(25, 25);
  await page.mouse.move(30, 30);
  assert.deepEqual(await page.evaluate(() => l), ['b pointerover', 'p mouseenter', 'b mouseenter']);
};
