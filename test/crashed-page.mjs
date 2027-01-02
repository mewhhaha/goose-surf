// A page whose process ends tells its clients which frames of other processes
// went with it, and then once of the crash. Playwright ends with "Frame has been detached" when
// it hears about one of them after that.
// KS_HOST names a native host; without it the Node host runs. With --chromium
// CHROMIUM has to do the same.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const native = process.env.KS_HOST || undefined, reference = process.argv.includes('--chromium');
const profile = reference && mkdtempSync(join(tmpdir(), 'crashed-page-'));
// One frame shares the page's process, as does the one in it. It has just
// loaded, so its network is about to be idle. The other is of another site, with a process of its own,
// and has something to tell all the time.
const server = createServer((request, response) => {
  response.setHeader('content-type', 'text/html');
  const other = `http://localhost:${server.address().port}`;
  if (request.url === '/') response.end(`<title>page</title><iframe src="/near"></iframe><iframe src="${other}/far"></iframe>`);
  else if (request.url === '/far') response.end(`<script>
    let n = 0;
    setInterval(() => { history.replaceState(0, '', '#' + ++n); console.log(n); fetch('/more').catch(() => {}); }, 20);
  </script>`);
  else response.end(request.url === '/near' ? 'near<iframe src="/deep"></iframe>' : 'deep');
}).listen(0, '127.0.0.1');
await once(server, 'listening');
const url = `http://127.0.0.1:${server.address().port}/`;

const host = reference ? spawn(process.env.CHROMIUM, ['--headless', '--site-per-process', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], {stdio:['ignore', 'ignore', 'pipe']}) :
  spawn(native ?? process.execPath, [...(native ? [] : ['host/ks-serve.mjs']), '--port', '0'], {stdio:['ignore', 'pipe', 'inherit']});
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

const waiting = new Map(), events = [], crashes = [];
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
  let said = '';
  for await (const data of host[reference ? 'stderr' : 'stdout'].iterator({destroyOnReturn:false})) if (/ws:\S+\s/.test(said += data)) break;
  host[reference ? 'stderr' : 'stdout'].resume();
  socket = new WebSocket(/ws:\S+/.exec(said)[0]);
  socket.onmessage = ({data}) => {
    const {id, method, params, sessionId, result, error} = JSON.parse(data);
    if (id) {
      if (error) waiting.get(id).reject(Error(error.message)); else waiting.get(id).resolve(result);
      waiting.delete(id);
    } else if (sessionId && sessionId === session) events.push({method, params});
    if (method?.endsWith('.targetCrashed')) crashes.push(method);
  };
  await once(socket, 'open');
  await send('Target.setDiscoverTargets', {discover:true});
  const {targetId} = await send('Target.createTarget', {url:'about:blank'});
  ({sessionId:session} = await send('Target.attachToTarget', {targetId, flatten:true}));
  for (const domain of ['Page', 'Runtime', 'Network']) await send(domain + '.enable');
  await send('Page.setLifecycleEventsEnabled', {enabled:true});
  const idle = family().length;
  // The second time the page is one that came after a crash.
  for (const round of [1, 2]) {
    events.length = crashes.length = 0;
    await send('Page.navigate', {url});
    await until('load', () => seen('Page.loadEventFired') && (reference || seen('Page.navigatedWithinDocument')));
    // Chromium has a target of its own for the frame of another site.
    const {frameTree} = await send('Page.getFrameTree');
    assert.deepEqual(frameTree.childFrames.map(f => new URL(f.frame.url).pathname), reference ? ['/near'] : ['/near', '/far'], `round ${round}`);
    if (!reference) assert.ok(family().length > idle, 'the other site has a process');
    await endPage();
    await until('crash', () => seen('Inspector.targetCrashed'));
    await delay(1000);
    // Requests that were under way may still be answered or fail.
    const crash = events.findIndex(e => e.method === 'Inspector.targetCrashed');
    const sent = new Set(events.slice(0, crash).filter(e => e.method === 'Network.requestWillBeSent').map(e => e.params.requestId));
    const after = events.slice(crash + 1).filter(e => !(e.method.startsWith('Network.') && e.method !== 'Network.requestWillBeSent' && sent.has(e.params.requestId)));
    const attached = events.filter(e => e.method === 'Page.frameAttached').map(e => e.params);
    // Chromium also says 'swap' as a frame gets a process of its own.
    const detached = events.slice(0, crash).filter(e => e.method === 'Page.frameDetached' && e.params.reason === 'remove').map(e => e.params.frameId);
    const near = frameTree.childFrames.find(f => f.frame.url.endsWith('/near')).frame.id;
    const far = attached.filter(f => f.frameId !== near && f.parentFrameId !== near).map(f => f.frameId);
    assert.deepEqual([attached.length, far.length], [3, 1], `round ${round}, the page's frames`);
    assert.deepEqual(after, [], `round ${round}, after the crash`);
    assert.deepEqual(detached, far, `round ${round}, the frame with a process of its own`);
    assert.deepEqual(crashes.toSorted(), ['Inspector.targetCrashed', 'Target.targetCrashed'], `round ${round}, each once`);
    if (!reference) await until('end of the other process', () => family().length <= idle);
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
  if (reference) { await once(host, 'exit'); rmSync(profile, {recursive:true, force:true, maxRetries:5}); }
}
