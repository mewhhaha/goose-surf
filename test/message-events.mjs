// Small messages to windows, workers, ports, sockets and from streams: what
// their events look like, who hears them and in which order, how the lines of
// an event stream are read, and that a row of messages keeps nothing waiting.
// KS_HOST names a native host; without it the Node host runs. --chromium
// checks the expectations in the browser CHROMIUM names.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {resolve} from 'node:path';

const {chromium} = createRequire(resolve(process.env.KITESURF_TEST_DEPS || 'examples', 'package.json'))('playwright-core');
const reference = process.argv.includes('--chromium');
const native = process.env.KS_HOST;
let host, browser;

const stream = '\ufeff: a comment\nid: 1\ndata: one\n\ndata:two\r\ndata:  three\r\n\r\nevent: named\rid\rdata\rdata: é:x\r\rdatax: no\ndata\n\nid: 7\nretry: 1x\n\nevent: quiet\n\nid: a\0b\ndata: last\n\ndata: unfinished';
const server = createServer((request, response) => {
  if (request.url === '/stream') {
    response.writeHead(200, {'content-type': 'text/event-stream'});
    // In pieces that cut lines, line ends and characters.
    const bytes = Buffer.from(stream);
    let at = 0;
    const next = () => { if (at >= bytes.length) return; response.write(bytes.subarray(at, at += 3)); setTimeout(next, 1); };
    next();
    return;
  }
  response.writeHead(200, {'content-type': 'text/html'});
  response.end(request.url === '/frame' ? '<!doctype html><script>onmessage = e => e.source.postMessage(e.data, "*")</script>' : '<!doctype html><title>t</title><div id=box style="width:10px;height:10px"></div>');
});
server.on('upgrade', (request, socket) => {
  const accept = createHash('sha1').update(request.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.on('error', () => {});
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  // All at once, right behind the answer: 300 short texts.
  const all = [];
  for (let i = 0; i < 300; i++) { const text = Buffer.from('m' + i); all.push(Buffer.from([129, text.length]), text); }
  socket.write(Buffer.concat(all));
});

// Runs in the page before everything else.
function helpers() {
  globalThis.start = code => new Worker(URL.createObjectURL(new Blob([code], {type: 'text/javascript'})));
  globalThis.heard = (target, type = 'message') => new Promise(done => target.addEventListener(type, e => setTimeout(done, 0, e), {once: true})); // once it has been dispatched
  globalThis.about = e => [e.constructor.name, Object.prototype.toString.call(e), e.type, e.isTrusted, e.bubbles, e.cancelable, e.composed, e.defaultPrevented, e.eventPhase, e.currentTarget, e.composedPath().length,
    JSON.stringify(e.data), e.origin.replace(location.origin, 'here'), e.lastEventId, Array.isArray(e.ports) && Object.isFrozen(e.ports), e.ports.length, e.userActivation === null, Object.getOwnPropertyNames(e).join(), e.timeStamp > 0 && e.timeStamp <= performance.now()].join('|');
}

async function looks() {
  const out = {};
  let wait = heard(window);
  postMessage({a: 1}, '*');
  let e = await wait;
  out.window = [about(e), e.source === window, e.target === window];
  const channel = new MessageChannel(), more = new MessageChannel();
  wait = heard(channel.port2); channel.port2.start();
  channel.port1.postMessage([1], [more.port1]);
  e = await wait;
  out.port = [about(e), e.source, e.target === channel.port2, e.ports[0] instanceof MessagePort];
  const worker = start('onmessage = e => postMessage([e.data, e.origin, e.source, e.target === self, e.ports.length, e.composedPath().length])');
  wait = heard(worker);
  worker.postMessage('x');
  e = await wait;
  out.worker = [about(e), e.source, e.target === worker];
  const [one, two] = [new BroadcastChannel('looks'), new BroadcastChannel('looks')];
  wait = heard(two);
  one.postMessage(null);
  e = await wait;
  out.cast = [about(e), e.source, e.target === two];
  one.close(); two.close();
  // One that is heard already can be used again, and changed.
  let again = 0;
  const target = new EventTarget();
  target.addEventListener('other', x => { again += x.isTrusted ? 100 : 1; });
  e.initMessageEvent('other', true, true, 5, 'o', 'i', window, [more.port2]);
  target.dispatchEvent(e); target.dispatchEvent(e);
  out.again = [again, e.type, e.bubbles, e.data, e.origin, e.lastEventId, e.source === window, e.ports.length, e.target === target];
  worker.terminate();
  // What a page adds to all objects doesn't get into the browser's own events.
  Object.prototype.bubbles = Object.prototype.cancelable = Object.prototype.composed = true;
  Object.prototype.lastEventId = 'mine';
  try {
    wait = heard(window);
    postMessage(0, '*');
    e = await wait;
    out.polluted = [e.bubbles, e.cancelable, e.composed, e.lastEventId];
  } finally { for (const k of ['bubbles', 'cancelable', 'composed', 'lastEventId']) delete Object.prototype[k]; }
  return out;
}

async function listeners() {
  const out = {}, log = [], {port1, port2} = new MessageChannel();
  const say = name => e => { log.push([name, e.eventPhase, e.currentTarget === port2, e.composedPath().length, Object.is(window.event, e)].join()); };
  const send = async () => { log.length = 0; const last = new Promise(ok => { port2.ok = ok; }); port1.postMessage(0); await last; return log.slice(); };
  const late = say('late'), gone = say('gone');
  port2.addEventListener('message', say('bubble'));
  port2.addEventListener('message', say('capture'), true);
  port2.addEventListener('message', say('once'), {once: true});
  port2.addEventListener('message', e => { port2.addEventListener('message', late); port2.addEventListener('message', say('late capture'), {capture: true, once: true}); port2.removeEventListener('message', gone); });
  port2.addEventListener('message', gone);
  port2.addEventListener('message', {handleEvent(e) { log.push('object ' + (this.handleEvent !== undefined)); }});
  port2.onmessage = say('handler');
  port2.addEventListener('message', () => { Promise.resolve().then(() => log.push('job')); });
  port2.addEventListener('message', () => { log.push('after job'); setTimeout(() => port2.ok(), 20); });
  out.first = await send();
  out.second = await send();
  // Added for the way back while the way there is still under way.
  const alone = new EventTarget(), order = [];
  alone.addEventListener('x', () => { order.push('there'); alone.addEventListener('x', () => order.push('back')); }, {capture: true, once: true});
  alone.dispatchEvent(new Event('x'));
  alone.dispatchEvent(new Event('x'));
  out.added = order;
  const stops = [];
  for (const how of ['stopPropagation', 'stopImmediatePropagation']) {
    const t = new EventTarget(), seen = [];
    t.addEventListener('x', e => { seen.push(1); e[how](); }, true);
    t.addEventListener('x', () => seen.push(2), true);
    t.addEventListener('x', () => seen.push(3));
    const x = new Event('x', {cancelable: true});
    t.addEventListener('x', e => e.preventDefault(), true);
    stops.push(seen.concat(t.dispatchEvent(x), x.eventPhase, x.currentTarget, x.cancelBubble, x.target === t).join());
  }
  out.stops = stops;
  const inside = new EventTarget(), x = new Event('x'), nested = [];
  inside.addEventListener('x', e => { try { inside.dispatchEvent(e); nested.push('no'); } catch (error) { nested.push(error.name); } });
  inside.dispatchEvent(x);
  const stopped = new Event('x'); stopped.stopPropagation();
  let calls = 0;
  const quiet = new EventTarget(); quiet.addEventListener('x', () => calls++); quiet.addEventListener('x', () => calls++, true);
  quiet.dispatchEvent(stopped);
  out.nested = [nested.join(), calls];
  // One listener that throws leaves the others alone.
  const errors = []; window.onerror = m => { errors.push(m); return true; };
  const thrower = new EventTarget(); thrower.addEventListener('x', () => { throw new Error('mine'); }); thrower.addEventListener('x', () => errors.push('next'));
  thrower.dispatchEvent(new Event('x'));
  window.onerror = null;
  out.errors = errors;
  return out;
}

async function lines() {
  const source = new EventSource('/stream'), got = [];
  await new Promise(ok => { const hear = e => { got.push([e.type, e.data, e.lastEventId, e.origin === location.origin, e.isTrusted].join('|')); if (e.data === 'last') ok(); }; source.onmessage = hear; source.addEventListener('named', hear); source.addEventListener('quiet', hear); });
  source.close();
  return got;
}

async function rows() {
  const out = {}, frame = document.createElement('iframe'), n = 1500;
  frame.src = '/frame';
  document.body.append(frame);
  await heard(frame, 'load');
  const inRow = async (n, send, target) => {
    let i = 0, jobs = 0, wrong = 0;
    const done = new Promise(ok => { target.onmessage = e => { if (e.data.i !== i || jobs !== i) wrong++; i++; Promise.resolve().then(() => jobs++); if (i === n) ok(); }; });
    for (let k = 0; k < n; k++) send({i: k});
    await done;
    target.onmessage = null;
    return wrong;
  };
  out.frame = await inRow(n, m => frame.contentWindow.postMessage(m, '*'), window);
  const worker = start('onmessage = e => postMessage(e.data)');
  out.worker = await inRow(n, m => worker.postMessage(m), worker);
  const socket = new WebSocket(location.origin.replace('http', 'ws') + '/'), texts = [];
  await new Promise(ok => { socket.onmessage = e => { texts.push(e.data); if (texts.length === 300) ok(); }; });
  out.socket = [texts.every((t, i) => t === 'm' + i), socket.readyState];
  socket.close();
  // What changes in the middle of a row is seen, and frames, timers and
  // watchers get their turn before a long one ends.
  const box = document.getElementById('box'), sizes = [];
  let ticks = 0, frames = 0, ended = false;
  const watcher = new ResizeObserver(l => { sizes.push(l.at(-1).contentRect.width); });
  watcher.observe(box);
  const timer = setInterval(() => { if (!ended) ticks++; }, 1);
  const again = () => { if (!ended) { frames++; requestAnimationFrame(again); } };
  requestAnimationFrame(again);
  await new Promise(ok => {
    const from = performance.now();
    let i = 0;
    worker.onmessage = () => {
      if (++i === 40) box.style.width = '20px';
      if (performance.now() - from > 300) { ended = true; ok(); return; }
      worker.postMessage(0);
    };
    for (let k = 0; k < 200; k++) worker.postMessage(0);
  });
  out.beside = [ticks > 3, frames > 1, sizes.at(-1)];
  // The last of a row leaves nothing undone.
  const {port1, port2} = new MessageChannel(), changed = new Promise(ok => { watcher.disconnect(); new ResizeObserver((l, o) => { if (l[0].contentRect.width === 30) { o.disconnect(); ok('seen'); } }).observe(box); });
  worker.onmessage = e => { if (e.data === 99) box.style.width = '30px'; };
  await new Promise(ok => setTimeout(ok, 50));
  for (let k = 0; k < 100; k++) worker.postMessage(k);
  out.last = await Promise.race([changed, new Promise(ok => setTimeout(ok, 5000, 'never'))]);
  clearInterval(timer);
  worker.terminate();
  return out;
}

const event = (data, origin, ports = 0) => `MessageEvent|[object MessageEvent]|message|true|false|false|false|false|0||0|${data}|${origin}||true|${ports}|true|isTrusted|true`;
try {
  if (reference) browser = await chromium.launch({executablePath: process.env.CHROMIUM || undefined});
  else {
    host = spawn(native || process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'], {stdio: ['ignore', 'pipe', 'inherit']});
    const [line] = await once(host.stdout, 'data');
    browser = await chromium.connectOverCDP(/ws:\S+/.exec(String(line))[0]);
  }
  await once(server.listen(0, '127.0.0.1'), 'listening');
  const page = await browser.newPage();
  await page.addInitScript(helpers);
  await page.goto(`http://127.0.0.1:${server.address().port}/`);

  assert.deepEqual(await page.evaluate(looks), {
    window: [event('{"a":1}', 'here'), true, true],
    port: [event('[1]', '', 1), null, true, true],
    worker: [event('["x","",null,true,0,1]', ''), null, true],
    cast: [event('null', 'here'), null, true],
    again: [2, 'other', true, 5, 'o', 'i', true, 1, true],
    polluted: [false, false, false, ''],
  });
  console.log('ok looks');
  const both = name => `${name},2,true,1,true`;
  // The DOM standard has those for capture come first. Chromium doesn't see to
  // that for targets that aren't nodes.
  if (!reference) assert.deepEqual(await page.evaluate(listeners), {
    first: [both('capture'), both('bubble'), both('once'), 'object true', both('handler'), 'job', 'after job'],
    second: [both('capture'), both('late capture'), both('bubble'), 'object true', both('handler'), 'job', 'after job', both('late')],
    added: ['there', 'back', 'back'],
    stops: ['1,2,false,0,,false,true', '1,true,0,,false,true'],
    nested: ['InvalidStateError', 0],
    errors: ['Uncaught Error: mine', 'next'],
  });
  console.log('ok listeners');
  assert.deepEqual(await page.evaluate(lines), ['message|one|1|true|true', 'message|two\n three|1|true|true', 'named|\né:x||true|true', 'message|||true|true', 'message|last|7|true|true']);
  console.log('ok lines');
  assert.deepEqual(await page.evaluate(rows), {frame: 0, worker: 0, socket: [true, 1], beside: [true, true, 20], last: 'seen'});
  console.log('ok rows');
} finally {
  if (reference) await browser?.close();
  host?.kill();
}
process.exit();
