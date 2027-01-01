// A page whose process ends tells its clients once. The frames in it go with
// it: a client drops them when it hears of the crash, and Playwright ends with
// "Frame has been detached" when it hears about one of them after that.
// KS_HOST names a native host; without it the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {readFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {setTimeout as delay} from 'node:timers/promises';

const native = process.env.KS_HOST || undefined;
// One frame shares the page's process and has just loaded, so its network is
// about to be idle. The other is of another site, with a process of its own,
// and has something to tell all the time.
const server = createServer((request, response) => {
  response.setHeader('content-type', 'text/html');
  const other = `http://localhost:${server.address().port}`;
  if (request.url === '/') response.end(`<title>page</title><iframe src="/near"></iframe><iframe src="${other}/far"></iframe>`);
  else if (request.url === '/far') response.end(`<script>
    let n = 0;
    setInterval(() => { history.replaceState(0, '', '#' + ++n); console.log(n); fetch('/more').catch(() => {}); }, 20);
  </script>`);
  else response.end('near');
}).listen(0, '127.0.0.1');
await once(server, 'listening');
const url = `http://127.0.0.1:${server.address().port}/`;

const host = spawn(native ?? process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'], {stdio:['ignore', 'pipe', 'inherit']});
// The processes that the host started, and those that they started.
function family(pid = host.pid) {
  let text = '';
  try { text = readFileSync(`/proc/${pid}/task/${pid}/children`, 'utf8'); } catch {}
  return text.split(' ').filter(Boolean).flatMap(child => [+child, ...family(+child)]);
}
function ticks(pid) {
  try {
    const fields = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' ');
    return +fields[11] + +fields[12];
  } catch { return 0; }
}
// The page's process is the one that works when its script does.
async function endPage() {
  const before = new Map(family().map(pid => [pid, ticks(pid)]));
  send('Runtime.evaluate', {expression:'for (;;);'}).catch(() => {});
  const work = pid => ticks(pid) - (before.get(pid) ?? 0);
  for (;;) {
    await delay(50);
    const [busy] = family().sort((a, b) => work(b) - work(a));
    if (work(busy) > 50) return process.kill(busy, 'SIGKILL');
  }
}

const waiting = new Map(), events = [];
let socket, session, last = 0;
const send = (method, params = {}) => new Promise((resolve, reject) => {
  waiting.set(++last, {resolve, reject});
  socket.send(JSON.stringify({id:last, method, params, sessionId:session}));
});
const until = async (what, done) => {
  for (const end = Date.now() + 40000; !done(); await delay(10)) assert.ok(Date.now() < end, `no ${what}: ${events.map(e => e.method)}`);
};
const seen = (method, name) => events.some(e => e.method === method && (name === undefined || e.params.name === name));

try {
  const [line] = await once(host.stdout, 'data');
  socket = new WebSocket(/ws:\S+/.exec(String(line))[0]);
  socket.onmessage = ({data}) => {
    const {id, method, params, sessionId, result, error} = JSON.parse(data);
    if (id) {
      if (error) waiting.get(id).reject(Error(error.message)); else waiting.get(id).resolve(result);
      waiting.delete(id);
    } else if (sessionId && sessionId === session) events.push({method, params});
  };
  await once(socket, 'open');
  const {targetId} = await send('Target.createTarget', {url:'about:blank'});
  ({sessionId:session} = await send('Target.attachToTarget', {targetId, flatten:true}));
  for (const domain of ['Page', 'Runtime', 'Network']) await send(domain + '.enable');
  await send('Page.setLifecycleEventsEnabled', {enabled:true});
  const idle = family().length;
  // The second time the page is one that came after a crash.
  for (const round of [1, 2]) {
    events.length = 0;
    await send('Page.navigate', {url});
    await until('load', () => seen('Page.loadEventFired') && seen('Page.navigatedWithinDocument'));
    const {frameTree} = await send('Page.getFrameTree');
    assert.deepEqual(frameTree.childFrames.map(f => new URL(f.frame.url).pathname), ['/near', '/far'], `round ${round}`);
    assert.ok(family().length > idle, 'the other site has a process');
    await endPage();
    await until('crash', () => seen('Inspector.targetCrashed'));
    await delay(1000);
    // Requests that were under way may still be answered or fail.
    const crash = events.findIndex(e => e.method === 'Inspector.targetCrashed');
    const sent = new Set(events.slice(0, crash).filter(e => e.method === 'Network.requestWillBeSent').map(e => e.params.requestId));
    const after = events.slice(crash + 1).filter(e => !(e.method.startsWith('Network.') && e.method !== 'Network.requestWillBeSent' && sent.has(e.params.requestId)));
    assert.deepEqual(after, [], `round ${round}, after the crash`);
    await until('end of the other process', () => family().length <= idle);
  }
  console.log('A page that crashed tells of it once, ends the processes of its frames and can load again');
} catch (error) {
  console.error(events.slice(-5));
  throw error;
} finally {
  socket?.close();
  host.kill();
  server.close();
  server.closeAllConnections();
}
