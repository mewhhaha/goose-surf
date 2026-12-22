// Manual #255 experiment. Use the Node entry in the current immutable worktree
// with Puppeteer from the reviewed runner checkout. No WPT inputs or verdicts.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline';

const modes = ['plain', 'reflect'];
const expected = mode => ['before', mode + '-start', 'attribute-title', 'property-title',
  'attribute-htmlFor', 'property-htmlFor', 'checks-36', 'script-end', 'parser-tail',
  'document-dom', 'window-load'];
const known = new Set(modes.flatMap(expected).concat('wrong-title', 'wrong-htmlFor'));

export async function observe(page, base, mode) {
  const url = new URL('/' + mode + '/card.html', base);
  if (!modes.includes(mode) || url.protocol !== 'http:' || url.hostname !== '127.0.0.1')
    throw Error('Expected local card');
  const script = new URL('labels.js', url).href;
  const events = [], markers = [];
  const current = () => page.url() === url.href;
  const matches = req => req.frame() === page.mainFrame() && req.url() === script;
  const handlers = {
    requestfinished(req) { if (matches(req)) events.push('delivered'); },
    requestfailed(req) { if (matches(req)) events.push('request-failed'); },
    console(message) {
      if (!current() || message.type() !== 'log') return;
      const text = message.text();
      if (!text.startsWith('card255/')) return;
      const name = known.has(text.slice(8)) ? text.slice(8) : 'unknown-marker';
      markers.push(name);
      events.push(name);
    },
    pageerror() { if (current()) events.push('page-error'); },
    domcontentloaded() { if (current()) events.push('host-dom'); },
    load() { if (current()) events.push('host-load'); },
  };
  for (const [event, fn] of Object.entries(handlers)) page.on(event, fn);
  try {
    const response = await page.goto(url.href, { timeout: 31000 });
    events.push(response?.status() === 200 && current() ? 'resolved' : 'wrong-document');
  } catch (error) {
    events.push(error?.name === 'TimeoutError' ? 'timeout' : 'rejected');
  } finally {
    for (const [event, fn] of Object.entries(handlers)) page.off(event, fn);
  }
  // Require the exact page sequence and both host events. Avoid assuming
  // transport notifications and page console messages share a queue.
  const host = events.filter(name => name.startsWith('host-'));
  const ok = markers.join() === expected(mode).join() && host.join() === 'host-dom,host-load' &&
    events.at(-1) === 'resolved' && events.includes('delivered') && events.length === markers.length + 4;
  return { events, ok };
}

export async function runCard(puppeteer, base, mode, observer = observe) {
  const host = spawn(process.execPath, ['host/ks-serve.mjs', '--port', '0'],
    { stdio: ['ignore', 'pipe', 'ignore'] });
  const lines = createInterface({ input: host.stdout });
  let browser;
  try {
    const endpoint = await Promise.race([
      once(lines, 'line').then(([line]) => /ws:\S+/.exec(line)?.[0]),
      once(host, 'exit').then(() => null),
    ]);
    if (!endpoint) throw Error('No host');
    browser = await puppeteer.connect({ browserWSEndpoint: endpoint });
    return await observer(await browser.newPage(), base, mode);
  } finally {
    lines.close();
    try { await browser?.disconnect(); } finally { host.kill(); }
  }
}

async function main() {
  const puppeteer = createRequire(new URL('../.kitesurf-wpt-ci/package.json', import.meta.url))('puppeteer-core');
  const routes = new Map();
  for (const file of ['card.html', 'labels.js']) {
    const data = readFileSync(new URL('./fixtures/reflection255/' + file, import.meta.url));
    for (const mode of modes) routes.set('/' + mode + '/' + file, data);
  }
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
    for (const mode of modes) {
      const result = await runCard(puppeteer, base, mode)
        .catch(() => ({ events: ['setup-error'], ok: false }));
      console.log(mode, ...result.events, 'complete', Number(result.ok));
      if (!result.ok) process.exitCode = 1;
    }
  } finally {
    server.close();
  }
}
if (import.meta.main) await main().catch(() => {
  console.log('setup-error');
  process.exitCode = 1;
});
