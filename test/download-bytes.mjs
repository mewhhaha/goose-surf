// A download arrives on the disk byte for byte, under its own name and nowhere
// else, and the host needs little more memory than the file has bytes. KS_HOST
// names a native host; without it the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const native = process.env.KS_HOST;
const files = new Map([
  ['all.bin', Buffer.from(Array.from({length: 65536 * 3}, (_, i) => i < 65536 ? i >> 8 : i * 7 & 255))],
  ['empty.bin', Buffer.alloc(0)],
  ['line.bin', Buffer.from('\n{"dir":"/","file":"x"}\n\r\n\0')],
  ['quote " and \\ back.bin', Buffer.from('quoted')],
  ['snow 雪 ü.bin', Buffer.from('\ufeffsnow 雪', 'utf8')],
  ['large.bin', Buffer.alloc(4e7, Buffer.from(Array.from({length: 256}, (_, i) => 255 - i)))],
]);
const server = createServer((req, res) => {
  const name = decodeURIComponent(req.url.slice(1));
  if (!name) { res.setHeader('Content-Type', 'text/html'); res.end('page'); return; }
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Content-Disposition', 'attachment');
  res.end(files.get(name));
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const url = `http://127.0.0.1:${server.address().port}/`;
const top = mkdtempSync(join(tmpdir(), 'download-bytes-'));
const host = spawn(native || process.execPath, [...(native ? [] : [fileURLToPath(new URL('../host/ks-serve.mjs', import.meta.url))]), '--port', '0'], {stdio: ['ignore', 'pipe', 'inherit']});
const memory = name => Number(new RegExp(`${name}:\\s+(\\d+)`).exec(readFileSync(`/proc/${host.pid}/status`, 'utf8'))[1]) / 1024;
try {
  const [line] = await once(host.stdout, 'data');
  const client = new WebSocket(/ws:\S+/.exec(String(line))[0]);
  await once(client, 'open');
  const waiting = new Map(), ended = [];
  let last = 0, wake = () => {};
  client.addEventListener('message', ({data}) => {
    const message = JSON.parse(data);
    if (message.id) { waiting.get(message.id)?.(message); waiting.delete(message.id); }
    else if (message.method === 'Browser.downloadProgress' && message.params.state !== 'inProgress') { ended.push(message.params); wake(); }
  });
  const send = (method, params, sessionId) => new Promise(done => {
    waiting.set(++last, done);
    client.send(JSON.stringify({id: last, method, params, sessionId}));
  });
  const {result: {targetId}} = await send('Target.createTarget', {url});
  const {result: {sessionId}} = await send('Target.attachToTarget', {targetId, flatten: true});
  async function download(name, downloadPath, behavior = 'allow') {
    await send('Browser.setDownloadBehavior', {behavior, downloadPath, eventsEnabled: true});
    ended.length = 0;
    const done = new Promise(resolve => { wake = resolve; });
    send('Page.navigate', {url: url + encodeURIComponent(name)}, sessionId);
    await done;
    assert.equal(ended.length, 1);
    return ended[0];
  }

  const dir = join(top, 'new', 'deeper'); // made for the first file
  for (const [name, bytes] of files) {
    if (native && name === 'large.bin') writeFileSync(`/proc/${host.pid}/clear_refs`, '5'); // starts VmHWM again
    const before = memory('VmRSS');
    const {state, totalBytes, receivedBytes} = await download(name, dir);
    assert.deepEqual([state, totalBytes, receivedBytes], ['completed', bytes.length, bytes.length], name);
    const saved = name.replace('\\', '_');
    assert.ok(readFileSync(join(dir, saved)).equals(bytes), name);
    if (native && name === 'large.bin') {
      const most = memory('VmHWM') - before;
      console.log(`${bytes.length} bytes took ${most | 0} MB of memory`);
      assert.ok(most < 360, `${most} MB`);
    }
  }
  assert.deepEqual(readdirSync(dir).sort(), [...files.keys()].map(name => name.replace('\\', '_')).sort());

  // A file that is there stays, and the new one gets a number.
  const first = files.get('all.bin');
  files.set('all.bin', Buffer.from('short'));
  assert.equal((await download('all.bin', dir)).filePath, join(dir, 'all (1).bin'));
  assert.ok(readFileSync(join(dir, 'all.bin')).equals(first));
  assert.equal(readFileSync(join(dir, 'all (1).bin'), 'latin1'), 'short');
  const {guid} = await download('all.bin', top, 'allowAndName');
  assert.equal(readFileSync(join(top, guid), 'latin1'), 'short');

  // Nowhere to go.
  assert.equal((await download('all.bin', join(dir, 'all.bin', 'under a file'))).state, 'canceled');
  assert.equal((await download('all.bin', join(top, 'denied'), 'deny')).state, 'canceled');
  assert.ok(!existsSync(join(top, 'denied')));
  client.close();
  console.log('Downloads arrive whole');
} finally {
  host.kill();
  server.close();
  server.closeAllConnections();
  rmSync(top, {recursive: true, force: true});
}
