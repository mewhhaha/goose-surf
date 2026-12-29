// The native host passes a page's picture or string on without parsing it. A
// page process that is not to be trusted takes the engine's place here, and
// sends such replies with any byte, in any pieces and of any length. KS_HOST
// names a native host; without it the Node host runs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';

const native = process.env.KS_HOST;
const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=';
const filled = size => letters.repeat(Math.ceil(size / letters.length)).slice(0, size);
const parts = {
  image: ['{"data":"', '"}'],
  string: ['{"result":{"type":"string","value":"', '"}}'],
};

// The page's side: `--from SOCKET ASSETS`, as ks-serve starts its engine.
if (process.argv[2] === '--from') {
  const server = createServer(socket => {
    let text = '', queue = Promise.resolve(), held = Buffer.alloc(0);
    socket.on('error', () => {});
    // The host kills this process with the page. Linux never gives one this number.
    socket.write('{"pid":4194305}\n');
    async function answer(message) {
      if (message.t === 'commit') socket.write('{"committed":true}\n{"lifecycle":"DOMContentLoaded"}\n{"lifecycle":"load"}\n');
      if (message.t !== 'cdp') return;
      let sent = message.params?.reply;
      if (message.method === 'Runtime.evaluate' && message.params.expression.startsWith('{')) sent = JSON.parse(message.params.expression);
      if (!sent) { socket.write(`{"id":${message.id},"result":{}}\n{"idle":-1}\n`); return; }
      const [open, close] = parts[sent.kind];
      const [before, after] = [sent.before, sent.after].map((text = '') => text.repeat(sent.times ?? 1));
      const head = `${before}{"id":${message.id},"result":${open}`;
      const size = sent.size ?? sent.line - `{"id":${message.id},"result":${open}${close}}`.length;
      let line = Buffer.from(`${head}${filled(size)}${close}}${sent.unfinished ? '' : '\n'}${after}`, 'latin1');
      if (sent.odd) line[head.length + sent.odd[0]] = sent.odd[1];
      line = Buffer.concat([held, line]);
      held = Buffer.alloc(0);
      if (sent.hold) { held = line; return; }
      let from = 0;
      for (const cut of sent.cuts ?? []) {
        // Below 0 it counts from the end.
        const to = Math.min(Math.max(from, cut < 0 ? line.length + cut : cut), line.length);
        if (to === from) continue;
        socket.write(line.subarray(from, to));
        from = to;
        await delay(2);
      }
      socket.write(line.subarray(from));
      if (sent.after) return;
      await delay(1);
      socket.write('{"idle":-1}\n');
    }
    socket.on('data', data => {
      const lines = (text += data).split('\n');
      text = lines.pop();
      for (const line of lines) if (line) queue = queue.then(() => answer(JSON.parse(line)));
    });
  });
  server.listen(process.argv[3], () => process.stdout.write('1'));
  process.stdin.on('end', () => process.exit()).resume();
} else await check();

async function check() {
  const dir = mkdtempSync(join(tmpdir(), 'page-replies-'));
  const engine = join(dir, 'engine');
  writeFileSync(engine, `#!/bin/sh\nexec "${process.execPath}" "${fileURLToPath(import.meta.url)}" "$@"\n`, {mode: 0o755});
  const limit = 24e6;
  const host = spawn(native || process.execPath, [...(native ? [] : [fileURLToPath(new URL('../host/ks-serve.mjs', import.meta.url))]), '--port', '0', '--engine', engine, '--assets', 'out/assets'],
    {stdio: ['ignore', 'pipe', 'pipe'], env: {...process.env, KS_MAX_PAGE_BYTES: String(limit)}});
  let problems = '';
  host.stderr.on('data', data => { problems += data; });
  try {
    const [line] = await once(host.stdout, 'data');
    const client = await connect(/ws:\S+/.exec(String(line))[0]);
    const page = await client.open();
    const other = await client.open();
    const image = async (reply, target = page) => (await target('Page.captureScreenshot', {format: 'png', reply: {kind: 'image', ...reply}})).data;
    const string = async (reply, target = page) => (await target('Runtime.evaluate', {expression: JSON.stringify({kind: 'string', ...reply})})).result.value;

    const same = async (reply, target) => {
      const {size} = reply, expected = filled(size);
      assert.ok(await image(reply, target) === expected, `picture ${JSON.stringify(reply).slice(0, 200)}`);
      assert.ok(await string(reply, target) === expected, `string ${JSON.stringify(reply).slice(0, 200)}`);
    };

    // Any byte at every place of a word. JSON allows some in a string, and
    // those of a broken character are replaced. The rest never reach the client.
    const text = filled(5000);
    for (let at = 96; at < 104; at++) {
      const lost = [];
      for (let byte = 0; byte < 256; byte++) {
        const reply = {size: 5000, odd: [at, byte]};
        if (byte < 32 || byte === 34 || byte === 92) { lost.push(reply); continue; }
        const expected = text.slice(0, at) + (byte < 128 ? String.fromCharCode(byte) : '\ufffd') + text.slice(at + 1);
        assert.equal(await image(reply), expected, `byte ${byte} at ${at}`);
      }
      if (!native) continue; // a line that isn't JSON ends the Node host
      const broken = await client.open();
      for (const reply of lost) image(reply, broken).catch(() => {});
      await same({size: 5000}, broken);
    }
    console.log('Every byte at every place of a word: passed on, replaced or refused');

    for (let size = 4090; size < 4110; size++) await same({size});
    const before = '{"raster":0}\n\n\n';
    for (const size of [4099, 70001, 400003]) {
      for (let cut = 1; cut < 72; cut += size < 5000 ? 1 : 5) await same({size, before, cuts: [cut]});
      for (let cut = -7; cut < 0; cut++) await same({size, before, cuts: [cut]});
      await same({size, before, cuts: [3, 20, 60, 65536, 65537, 131072, -3, -2, -1]});
      await same({size, after: '\n\n{"idle":-1}\n{"raster":0}\n'});
      await same({size, after: '{"raster":0}\n', times: 4000});
      await same({size, before: '{"raster":0}\n', times: 6000});
      // The start of the next line comes along.
      assert.ok(await image({size, after: '{"idle":-1}\n{"ras'}) === filled(size));
      assert.ok(await image({size, before: 'ter":0}\n'}) === filled(size));
    }
    console.log('Lines in pieces, several in one read, and empty ones arrive whole');

    // A PDF comes the same way, or is kept for a client that reads it later.
    for (const size of [5000, 900001]) {
      const reply = {kind: 'image', size};
      assert.ok((await page('Page.printToPDF', {reply})).data === filled(size), `PDF of ${size}`);
      const {data, stream} = await page('Page.printToPDF', {reply, transferMode: 'ReturnAsStream'});
      assert.equal(data, '');
      await same({size: 6000});
      assert.ok((await page('IO.read', {handle: stream})).data === filled(size), `PDF of ${size} as a stream`);
    }
    console.log('PDFs arrive whole, at once and as a stream');

    // The answers to two calls in one read, and many at once to a client that
    // doesn't read for a while.
    for (const [first, second] of [[5000, 5001], [500000, 5001], [5000, 500001], [500000, 900001]]) {
      const values = await Promise.all([image({size: first, hold: true}), string({size: second})]);
      assert.ok(values[0] === filled(first) && values[1] === filled(second), `${first} and ${second}`);
    }
    const tabs = [page, other, await client.open(), await client.open()];
    const sizes = [3e6, 9000, 7e6 + 1, 300001];
    const all = Promise.all(sizes.flatMap((size, i) => [image({size}, tabs[i]), string({size: size + 3}, tabs[3 - i]), image({size: size + 5}, tabs[i])]));
    await delay(1);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
    const wanted = sizes.flatMap(size => [size, size + 3, size + 5]);
    (await all).forEach((value, i) => assert.ok(value === filled(wanted[i]), `reply ${i} of a slow client`));
    console.log('Replies that share a read or wait for the client keep their order and bytes');

    if (native) { // the Node host has no limit
      // The limit counts the line without its end.
      assert.equal((await image({line: limit}, other)).length, limit - '{"id":,"result":{"data":""}}'.length - 1);
      for (const reply of [{line: limit + 1}, {line: limit + 100, unfinished: true}]) {
        const large = await client.open();
        await assert.rejects(image(reply, large), /crashed|closed/, JSON.stringify(reply));
        await same({size: 5000});
      }
      console.log('A line past the limit ends only its page');
    }

    // What is left of a read must not move for each line in it.
    const start = performance.now();
    await same({size: 5000, before: '\n', times: 1e5});
    const time = performance.now() - start;
    console.log(`200,000 empty lines take ${time.toFixed()} ms`);
    assert.ok(time < 3000, `${time.toFixed()} ms`);
    client.close();

    if (native) await checkPipe(engine);
  } catch (error) {
    console.error(problems);
    throw error;
  } finally {
    host.kill();
    rmSync(dir, {recursive: true, force: true});
  }
}

// The same replies over the pipe of --remote-debugging-pipe.
async function checkPipe(engine) {
  const host = spawn(native, ['--remote-debugging-pipe', '--engine', engine, '--assets', 'out/assets'],
    {stdio: ['ignore', 'inherit', 'inherit', 'pipe', 'pipe']});
  try {
    const client = protocol(message => host.stdio[3].write(message + '\0'));
    let rest = [];
    host.stdio[4].on('data', data => {
      for (let end; (end = data.indexOf(0)) >= 0; data = data.subarray(end + 1)) {
        client.receive(Buffer.concat([...rest, data.subarray(0, end)]).toString());
        rest = [];
      }
      rest.push(data);
    });
    const page = await client.open();
    for (const size of [5000, 262100, 1e6, 3e6 + 1]) {
      const calls = Array.from({length: 3}, () => page('Page.captureScreenshot', {format: 'png', reply: {kind: 'image', size}}));
      for (const {data} of await Promise.all(calls)) assert.ok(data === filled(size), `${size} over the pipe`);
    }
    console.log('Replies arrive whole over the pipe too');
  } finally { host.kill(); }
}

async function connect(url) {
  const socket = new WebSocket(url), client = protocol(message => socket.send(message));
  socket.onmessage = ({data}) => client.receive(data);
  socket.onclose = event => client.fail(Error(`connection closed ${event.code} ${event.reason}`));
  await once(socket, 'open');
  return {...client, close: () => socket.close()};
}

function protocol(write) {
  const waiting = new Map();
  let last = 0;
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    waiting.set(++last, {resolve, reject, sessionId});
    write(JSON.stringify({id: last, method, params, sessionId}));
  });
  const fail = (error, sessionId) => {
    for (const [id, call] of waiting) if (!sessionId || call.sessionId === sessionId) { waiting.delete(id); call.reject(error); }
  };
  return {
    fail,
    receive(text) {
      const message = JSON.parse(text);
      if (message.method === 'Inspector.targetCrashed') fail(Error('crashed'), message.sessionId);
      const call = waiting.get(message.id);
      waiting.delete(message.id);
      if (message.error) call?.reject(Error(message.error.message));
      else call?.resolve(message.result);
    },
    async open() {
      const {targetId} = await send('Target.createTarget', {url: 'about:blank'});
      const {sessionId} = await send('Target.attachToTarget', {targetId, flatten: true});
      return (method, params) => send(method, params, sessionId);
    },
  };
}
