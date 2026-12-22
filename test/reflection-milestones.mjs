// Diagnostic only. Two byte-pinned local documents, no WPT score or fixture overlay.
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { runCard } from './reflection-card.mjs';
import { gitRev } from './manifest.mjs';

const control = '/html/dom/historical.html';
const template = '/html/semantics/scripting-1/the-template-element/reflect-html-for.html';
const files = new Map([
  [control, 'dd5349fb04a003d12500164f3b64e0155dbdd23ad29d1cf67e429149d93c65e2'],
  [template, 'cf359e0ec3940de3fd3972f9d5bd348652dc26ac5bafb5e761c3e64ff5638e80'],
  ['/resources/testharness.js', '7a108d7cfa98ac413ddb38f82fd509fb2037dfcc25ccf466567520cbb6bdf1fa'],
  ['/resources/testharnessreport.js', '3777176fc736b0a78cf7617b9613b220f635daae7536ec7ebb99c61dbb525aae'],
  ['/html/dom/original-harness.js', 'c97eb07ba5f3e2c0129f62d0650b79a531481364d17cee785320ad4ed51882e3'],
  ['/html/dom/new-harness.js', '6d4ae4d01b8697894d957dfd5f2c0aa88b5c39a9de7a2759e55a4ac533613485'],
  ['/html/dom/reflection.js', 'cf8a748111ddc338056266e5f05ee0269c6df44a3ba406ef9a5dec11db2a467c'],
]);

export function fixtures(root) {
  if (gitRev(root) !== 'ed5a113c628a2fe255aad1861b2b6e6c230b1817') throw Error('Wrong WPT pin');
  const routes = new Map();
  for (const [path, digest] of files) {
    const body = readFileSync(join(root, path));
    if (createHash('sha256').update(body).digest('hex') !== digest) throw Error('Fixture drift');
    routes.set(path, body);
  }
  return routes;
}

// Attach after the parser-blocking testharness.js runs and before the page
// registers any tests. Never wrap test(), intercept a setter or change setup().
function attach(url, counts) {
  if (location.href !== url) return;
  document.addEventListener('load', function ready(event) {
    if (event.target?.localName !== 'script' ||
        event.target.src !== location.origin + '/resources/testharness.js') return;
    document.removeEventListener('load', ready, true);
    const mark = name => console.log('milestone255/' + name);
    let first = true, results = 0, failed = false;
    add_test_state_callback(() => {
      if (first) { first = false; mark('registered'); }
    });
    add_result_callback(test => {
      if (test.status !== 0 && !failed) { failed = true; mark('failed'); }
      if (counts.includes(++results)) mark('result-' + results);
    });
    add_completion_callback((tests, status) => {
      const total = counts[counts.length - 1];
      if (status.status !== 0 || failed || results !== total || tests.length !== total ||
          !tests.every(t => t.status === 0)) mark('invalid');
      else mark('complete');
    });
    mark('active');
  }, true);
}

export async function observe(page, base, mode) {
  const url = new URL(mode === 'template' ? template : control, base);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1') throw Error('Expected loopback');
  const counts = mode === 'template' ? [1, 38, 76, 365, 403] : [1, 13];
  const expected = ['active', 'registered', ...counts.map(n => 'result-' + n), 'complete'];
  const events = [];
  const current = () => page.url() === url.href;
  let finish;
  const done = new Promise(resolve => { finish = resolve; });
  const handlers = {
    console(message) {
      if (!current() || message.type() !== 'log') return;
      const text = message.text();
      if (!text.startsWith('milestone255/')) return;
      const name = text.slice('milestone255/'.length);
      events.push(expected.includes(name) || name === 'failed' || name === 'invalid' ? name : 'unknown');
      if (name === 'complete' || name === 'invalid') finish();
    },
    domcontentloaded() { if (current()) events.push('dom'); },
    load() { if (current()) events.push('load'); },
    pageerror() { if (current()) events.push('page-error'); },
  };
  await page.evaluateOnNewDocument(attach, url.href, counts);
  for (const [event, fn] of Object.entries(handlers)) page.on(event, fn);
  // The harness posts completion after window load. Share the navigation
  // budget with this callback rather than extending it by a second wait.
  let timer, settled, loaded = false;
  try {
    const deadline = new Promise(resolve => { timer = setTimeout(() => resolve('timeout'), 31000); });
    const navigation = page.goto(url.href, { timeout: 31000 }).then(async response => {
      if (response?.status() !== 200 || !current()) return 'wrong-document';
      loaded = true;
      if (!events.includes('active')) return 'inactive';
      await done;
      return 'resolved';
    });
    settled = await Promise.race([navigation, deadline]);
  } catch (error) {
    settled = error?.name === 'TimeoutError' ? 'timeout' : 'rejected';
  } finally {
    clearTimeout(timer);
    for (const [event, fn] of Object.entries(handlers)) page.off(event, fn);
  }
  if (loaded && settled === 'timeout') settled = 'completion-timeout';
  // Preserve observed order without assuming CDP console and page events share a queue.
  const host = name => name === 'dom' || name === 'load';
  const ok = settled === 'resolved' && events.filter(host).join() === 'dom,load' &&
    events.filter(name => !host(name)).join() === expected.join();
  return { events: [...events, settled], ok };
}

async function main() {
  const routes = fixtures(process.env.WPT_SRC);
  const puppeteer = createRequire(new URL('../.kitesurf-wpt-ci/package.json', import.meta.url))('puppeteer-core');
  const server = createServer((req, res) => {
    const body = routes.get(req.url);
    if (!body) return res.writeHead(404).end();
    res.setHeader('Content-Type', req.url.endsWith('.js') ? 'text/javascript' : 'text/html');
    res.end(body);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const base = 'http://127.0.0.1:' + server.address().port;
    for (const mode of ['control', 'template']) {
      const r = await runCard(puppeteer, base, mode, observe)
        .catch(() => ({ events: ['setup-error'], ok: false }));
      console.log(mode, ...r.events, 'observed', Number(r.ok));
      if (!r.ok) process.exitCode = 1;
    }
  } finally {
    server.close();
  }
}
if (import.meta.main) await main().catch(() => {
  console.log('setup-error');
  process.exitCode = 1;
});
