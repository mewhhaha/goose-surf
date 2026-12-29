// Times moving data in Goose Surf and Chromium, one case at a time.
//   node tools/perf/findings/network/bench.mjs                 list the cases
//   node tools/perf/findings/network/bench.mjs CASE [SIZE...]  median of --n runs (5), each in a fresh page
//   node tools/perf/findings/network/bench.mjs CASE SIZE --serve 8123
//                                                              keep serving it at /index for a profiler; the page has before() and run()
//   --goose  only Goose Surf      --n N  runs      --json  one line of JSON for each size
// KS_HOST and CHROMIUM pick other browsers. A run over --limit seconds (30) prints HUNG.
import { createServer } from 'node:http';
import { createServer as createTls } from 'node:https';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { gzipSync } from 'node:zlib';
import { Client, launch, Frames, frame } from '../../host/scenarios.mjs';
import { cases } from './cases.mjs';

const args = process.argv.slice(2), flag = (name, d) => { const i = args.indexOf(name); return i < 0 ? d : args.splice(i, 2)[1]; };
const only = args.includes('--goose') && args.splice(args.indexOf('--goose'), 1), json = args.includes('--json') && args.splice(args.indexOf('--json'), 1);
const runs = Number(flag('--n', 5)), limit = Number(flag('--limit', 30)), port = Number(flag('--serve', 0)), names = [], sizes = [];
for (const a of args) (/^\d+$/.test(a) ? sizes : names).push(/^\d+$/.test(a) ? Number(a) : a);
if (!names.length) { for (const [k, c] of Object.entries(cases)) console.log(k.padEnd(18), c.sizes.join(' ').padEnd(24), c.about); process.exit(); }

const lines = Buffer.alloc(64 << 20, 'The quick brown fox jumps over it. '), noise = Buffer.alloc(16 << 20);
for (let i = 0, r = 1; i < noise.length; i++) { r = Math.imul(r, 1664525) + 1013904223 | 0; noise[i] = r >>> 24; }
const wait = ms => new Promise(ok => setTimeout(ok, ms));
let page = {}; // path -> [type, body] of the case at hand
const answer = async (req, res) => {
  const u = new URL(req.url, 'http://x'), q = k => Number(u.searchParams.get(k) ?? 0);
  if (req.method === 'POST') { let n = 0; for await (const c of req) n += c.length; res.end(String(n)); return; }
  const send = (type, body, head = {}) => { res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store', ...head }); res.end(body); };
  if (page[u.pathname]) { const [type, body, head] = page[u.pathname]; send(type, body, head); return; }
  if (u.pathname === '/bytes') { const b = (q('noise') ? noise : lines).subarray(0, q('n')); send('application/octet-stream', b, { 'content-length': b.length }); return; }
  if (u.pathname === '/chunks') { // n pieces of the given size, each its own chunk
    res.writeHead(200, { 'content-type': 'text/plain', 'cache-control': 'no-store' }); res.flushHeaders();
    for (let i = 0; i < q('n'); i++) { res.write(lines.subarray(0, q('size'))); if (i % (q('every') || 1) === 0) await new Promise(setImmediate); }
    res.end(); return;
  }
  if (u.pathname === '/tiny') { if (q('delay')) await wait(q('delay')); send('text/plain', 'ok'); return; }
  res.writeHead(404); res.end();
};
const upgrade = (req, socket) => {
  const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.setNoDelay(true); socket.on('error', () => {});
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  // "burst N SIZE" asks for N messages of SIZE characters; anything else comes back.
  const f = new Frames((b, op) => {
    const m = b.length < 40 && /^burst (\d+) (\d+)$/.exec(b);
    if (m) for (let i = 0; i < m[1]; i++) socket.write(frame(lines.subarray(0, Number(m[2])), 1)); else socket.write(frame(b, op));
  });
  f.onclose = () => { socket.write(frame(Buffer.from([3, 232]), 8)); socket.end(); };
  socket.on('data', d => f.push(d));
};
const server = createServer({ keepAliveTimeout: 60000 }, answer).on('upgrade', upgrade).listen(port, '127.0.0.1');
await once(server, 'listening');
const origin = `http://127.0.0.1:${server.address().port}`, median = a => a.sort((x, y) => x - y)[a.length >> 1];

if (port) {
  const c = cases[names[0]], n = sizes[0];
  page = { '/index': ['text/html', '<!doctype html><title>t</title><p>x'], ...c.files?.(n, gzipSync) };
  if (!c.load) page['/index'][1] += `<script>before=async()=>{const n=${n};${c.before ?? ''}};run=async()=>{const n=${n};${c.run}}</script>`;
  console.log(origin + '/index');
  await new Promise(() => {});
}

async function time(browser, c, size) {
  const { targetId } = await browser.c.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await browser.c.send('Target.attachToTarget', { targetId, flatten: true });
  await browser.c.send('Page.enable', {}, sessionId);
  if (c.network) await browser.c.send('Network.enable', {}, sessionId);
  const run = async expression => {
    const r = await browser.c.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  const go = async path => { const loaded = browser.c.event(sessionId, 'Page.loadEventFired'); await browser.c.send('Page.navigate', { url: origin + path }, sessionId); await loaded; };
  if (!c.load) await go('/index');
  if (c.before) await run(`(async()=>{const n=${size};${c.before}})()`);
  await wait(30);
  const t = performance.now();
  if (c.load) await go('/index');
  const got = c.run ? await run(`(async()=>{const n=${size};const t0=performance.now();const r=await(async()=>{${c.run}})();return[r,performance.now()-t0]})()`) : [];
  const ms = c.inside ? got[1] : performance.now() - t;
  if (c.expect && String(got[0]) !== String(c.expect(size))) throw new Error(`expected ${c.expect(size)}, got ${String(got[0]).slice(0, 200)}`);
  if (c.after) await run(c.after);
  await browser.c.send('Target.closeTarget', { targetId }); await wait(20);
  return ms;
}
for (const name of names) {
  const c = cases[name];
  if (!c) throw new Error('No case ' + name);
  for (const size of sizes.length ? sizes : c.sizes) {
    page = { '/index': ['text/html', '<!doctype html><title>t</title><p>x'], ...c.files?.(size, gzipSync) };
    const row = { case: name, size };
    for (const kind of only ? ['goose'] : ['goose', 'chromium']) {
      const b = await launch(kind), times = []; b.c = await Client.open(b);
      try {
        for (let i = -1; i < runs; i++) {
          let timer; const late = new Promise((_, no) => { timer = setTimeout(() => no(new Error('HUNG')), limit * 1000); });
          try { const ms = await Promise.race([time(b, c, size), late]); if (i >= 0) times.push(ms); } finally { clearTimeout(timer); }
        }
        row[kind] = Number(median(times).toFixed(2)); row[kind + 'Range'] = [times[0], times.at(-1)].map(x => Number(x.toFixed(1)));
      } catch (e) { row[kind] = e.message.slice(0, 300); }
      b.c.close(); await b.stop();
    }
    console.log(json ? JSON.stringify(row) : `${name.padEnd(18)} ${String(size).padStart(9)}  goose ${String(row.goose).padStart(8)} ms ${JSON.stringify(row.gooseRange ?? '')}${only ? '' : `  chromium ${String(row.chromium).padStart(8)} ms ${JSON.stringify(row.chromiumRange ?? '')}`}`);
  }
}
server.close(); process.exit();
