// WebSocket messages and uploads are described in base64 for the clients that
// listen to Network, and only for them. KS_HOST names a native host; without it
// the Node host runs, which also counts what it turns into base64.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {fileURLToPath} from 'node:url';

const native = process.env.KS_HOST;
const count = `import {Buffer} from 'node:buffer';
const text = Buffer.prototype.toString;
Buffer.prototype.toString = function (encoding, ...rest) {
  if (encoding === 'base64' && this.length >= 100000) process.stderr.write('base64 of ' + this.length + '\\n');
  return text.call(this, encoding, ...rest);
};`;

const server = createServer(async (req, res) => {
  let size = 0;
  for await (const data of req) size += data.length;
  res.setHeader('Content-Type', 'text/html');
  res.end(String(size));
});
// Sends each message back, whole and with its own opcode.
server.on('upgrade', (req, socket) => {
  const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  socket.on('error', () => {});
  socket.on('end', () => socket.end());
  let held = Buffer.alloc(0);
  socket.on('data', data => {
    held = Buffer.concat([held, data]);
    for (;;) {
      if (held.length < 14) return;
      const short = held[1] & 127, at = short === 127 ? 10 : short === 126 ? 4 : 2;
      const length = short === 127 ? Number(held.readBigUInt64BE(2)) : short === 126 ? held.readUInt16BE(2) : short;
      if (held.length < at + 4 + length) return;
      const mask = held.subarray(at, at + 4), body = Buffer.from(held.subarray(at + 4, at + 4 + length));
      for (let i = 0; i < length; i++) body[i] ^= mask[i & 3];
      const head = Buffer.from(held.subarray(0, at));
      head[1] = short;
      socket.write(head);
      socket.write(body);
      held = held.subarray(at + 4 + length);
    }
  });
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const url = `http://127.0.0.1:${server.address().port}/`;
const host = spawn(native || process.execPath, [...(native ? [] : ['--import', 'data:text/javascript,' + encodeURIComponent(count),
  fileURLToPath(new URL('../host/ks-serve.mjs', import.meta.url))]), '--port', '0'], {stdio: ['ignore', 'pipe', 'pipe']});
let said = '';
host.stderr.on('data', data => { said += data; });
const counted = async () => {
  await new Promise(done => setTimeout(done, 200));
  const n = said.split('base64 of ').length - 1;
  said = '';
  return n;
};
try {
  const [line] = await once(host.stdout, 'data');
  const client = new WebSocket(/ws:\S+/.exec(String(line))[0]);
  await once(client, 'open');
  const waiting = new Map(), events = [];
  let last = 0;
  client.addEventListener('message', ({data}) => {
    const message = JSON.parse(data);
    if (!message.id) { events.push(message); return; }
    const [resolve, reject] = waiting.get(message.id);
    waiting.delete(message.id);
    if (message.error) reject(new Error(message.error.message)); else resolve(message.result);
  });
  const send = (method, params, sessionId) => new Promise((resolve, reject) => {
    waiting.set(++last, [resolve, reject]);
    client.send(JSON.stringify({id: last, method, params, sessionId}));
  });
  const {targetId} = await send('Target.createTarget', {url});
  const attach = async () => (await send('Target.attachToTarget', {targetId, flatten: true})).sessionId;
  const first = await attach(), second = await attach();
  const evaluate = async expression => {
    const {result, exceptionDetails} = await send('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true}, first);
    assert.equal(exceptionDetails, undefined);
    return result.value;
  };
  for (let i = 0; await evaluate('location.href + document.readyState') !== url + 'complete'; i++) {
    assert.ok(i < 100);
    await new Promise(done => setTimeout(done, 50));
  }
  await evaluate(`new Promise((done, failed) => {
    socket = new WebSocket(location.href.replace('http', 'ws'));
    socket.binaryType = 'arraybuffer';
    socket.onopen = () => done(true);
    socket.onerror = failed;
  })`);
  // The message comes back as it went. Returns what each session heard.
  const size = 300000, bytes = Buffer.from(Array.from({length: size}, (_, i) => i * 7 & 255)).toString('base64');
  async function exchange(data) {
    events.length = 0;
    assert.equal(await evaluate(`new Promise(done => {
      const sent = ${data}, plain = typeof sent === 'string';
      socket.onmessage = ({data}) => done(plain ? data === sent : new Uint8Array(data).every((v, i) => v === sent[i]) && data.byteLength === sent.length);
      socket.send(sent);
    })`), true);
    return [first, second].map(id => events.filter(e => e.sessionId === id && /webSocketFrame/.test(e.method))
      .map(e => [e.method.slice(22), e.params.response.opcode, e.params.response.payloadData]));
  }
  const binary = `Uint8Array.from({length: ${size}}, (_, i) => i * 7)`;
  const heard = [['Sent', 2, bytes], ['Received', 2, bytes]];
  await counted();

  assert.deepEqual(await exchange(binary), [[], []]);
  assert.equal(await evaluate(`fetch('/', {method: 'POST', body: ${binary}}).then(r => r.text())`), String(size));
  if (!native) assert.equal(await counted(), 0, 'nobody listens');

  // The socket was open before anyone listened.
  await send('Network.enable', {}, first);
  assert.deepEqual(await exchange(binary), [heard, []]);
  if (!native) assert.equal(await counted(), 2, 'one listens');
  await send('Network.enable', {}, second);
  assert.deepEqual(await exchange(binary), [heard, heard]);
  assert.deepEqual(await exchange(`'fünf 雪'`), Array(2).fill([['Sent', 1, 'fünf 雪'], ['Received', 1, 'fünf 雪']]));
  await send('Network.disable', {}, first);
  assert.deepEqual(await exchange(binary), [[], heard]);
  events.length = 0;
  assert.equal(await evaluate(`fetch('/', {method: 'POST', body: ${binary}}).then(r => r.text())`), String(size));
  const asked = events.filter(e => e.method === 'Network.requestWillBeSent');
  assert.deepEqual(asked.map(e => [e.sessionId, e.params.request.hasPostData, e.params.request.postDataEntries[0].bytes === bytes]), [[second, true, true]]);

  await send('Target.detachFromTarget', {sessionId: second});
  await counted();
  assert.deepEqual(await exchange(binary), [[], []]);
  if (!native) assert.equal(await counted(), 0, 'the listener left');
  assert.deepEqual([...waiting], []);
  client.close();
  console.log('Large messages are described only for clients that listen');
} finally {
  host.kill();
  server.close();
  server.closeAllConnections();
}
