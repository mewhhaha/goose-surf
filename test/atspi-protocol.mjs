// The D-Bus messages of the AT-SPI provider, without a bus.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Bus, Variant, decode, encode, socketPath } from '../tools/atspi/dbus.mjs';
import { RELATIONS, ROLES, STATES } from '../tools/atspi/mapping.mjs';

const call = (signature, body) => encode('call', 7, { path: '/a', interface: 'a.b', member: 'C', destination: ':1.2' }, signature, body);
const back = (signature, body) => decode(call(signature, body)).body;

// A message of the specification's own layout, by hand: a signal with one string.
const bytes = Buffer.from([0x6c, 4, 1, 1, 7, 0, 0, 0, 9, 0, 0, 0, 0x31, 0, 0, 0,
  1, 1, 0x6f, 0, 2, 0, 0, 0, 0x2f, 0x61, 0, 0, 0, 0, 0, 0, 2, 1, 0x73, 0, 3, 0, 0, 0, 0x61, 0x2e, 0x62, 0, 0, 0, 0, 0,
  3, 1, 0x73, 0, 1, 0, 0, 0, 0x43, 0, 0, 0, 0, 0, 0, 0, 8, 1, 0x67, 0, 1, 0x73, 0, 0, 2, 0, 0, 0, 0x68, 0x69, 0]);
// The fields without the byte that pads them, and without the string of 7 bytes.
bytes.writeUInt32LE(bytes.length - 16 - 1 - 7, 12);
assert.deepEqual(encode('signal', 9, { path: '/a', interface: 'a.b', member: 'C' }, 's', ['hi']), bytes);
assert.deepEqual(decode(bytes), { kind: 'signal', flags: 1, serial: 9, path: '/a', interface: 'a.b', member: 'C', signature: 's', body: ['hi'] });
// The other byte order, which a caller may use.
const big = Buffer.from([0x42, 2, 0, 1, 0, 0, 0, 8, 0, 0, 0, 5, 0, 0, 0, 16, 5, 1, 0x75, 0, 0, 0, 0, 3, 8, 1, 0x67, 0, 2, 0x69, 0x6e, 0, 0xff, 0xff, 0xff, 0xfe, 0, 9, 0, 0]);
assert.deepEqual(decode(big), { kind: 'reply', flags: 0, serial: 5, replyTo: 3, signature: 'in', body: [-2, 9] });

for (const [signature, body] of [
  ['ybnqiu', [255, true, -5, 65535, -2147483648, 4294967295]], ['xt', [-9007199254740993n, 18446744073709551615n]], ['d', [0.1]], ['sog', ['h\u00e9\u{1f600}', '/a/b', 'a{sv}']],
  ['a(so)', [[['a', '/b'], ['', '/']]]], ['a{ss}', [{ a: 'b', c: '' }]], ['a(ua(so))', [[[1, []], [2, [['a', '/']]]]]], ['as', [[]]], ['yad', [1, []]], ['(ii)au', [[1, 2], [3, 4]]],
]) assert.deepEqual(back(signature, body), body, signature);
const [all] = back('a{sv}', [{ one: new Variant('s', 'x'), two: new Variant('a(ii)', [[1, 2]]) }]);
assert.deepEqual([all.one.signature, all.one.value, all.two.signature, all.two.value], ['s', 'x', 'a(ii)', [[1, 2]]]);
// What the protocol has no room for in a string.
assert.deepEqual(back('s', ['a\0b\ud800']), ['a\ufffdb\ufffd']);
assert.throws(() => call('a', [[]]), /bad signature/);
assert.throws(() => call('(s', [['a']]), /bad signature/);
for (const broken of [call('s', ['abc']).subarray(0, -3), Buffer.concat([call('', []).subarray(0, 12), Buffer.from([255, 0, 0, 0])])]) assert.throws(() => decode(broken), /ends early/);
// A variant in a variant in a variant, deeper than anything needs.
let deep = new Variant('y', 1);
for (let i = 0; i < 40; i++) deep = new Variant('v', deep);
assert.throws(() => back('v', [deep]), /too deeply/);

// A struct with nothing in it takes no room, so an array of them would never end.
assert.throws(() => decode(Buffer.from([0x6c, 1, 0, 1, 16, 0, 0, 0, 1, 0, 0, 0, 9, 0, 0, 0, 8, 1, 0x67, 0, 3, 0x61, 0x28, 0x29, 0, 0, 0, 0, 0, 0, 0, 0, 8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])), /bad signature/);
// An array whose last entry goes past its end.
const past = call('ai', [[1, 2]]);
past.writeUInt32LE(6, past.length - 12);
assert.throws(() => decode(past), /past its end/);

// A bus that says things that a provider must live through.
const folder = await mkdtemp(join(tmpdir(), 'atspi-')), server = createServer(), heard = [];
try {
  await new Promise(resolve => server.listen(join(folder, 'bus'), resolve));
  const other = new Promise(resolve => server.once('connection', socket => {
    let auth = true, rest = Buffer.alloc(0);
    socket.on('data', data => {
      if (auth) {
        if (!data.includes('BEGIN')) { socket.write('OK 0\r\n'); return; }
        auth = false;
        data = data.subarray(data.indexOf('BEGIN\r\n') + 7);
      }
      for (rest = Buffer.concat([rest, data]); rest.length >= 16;) {
        const fields = rest.readUInt32LE(12), size = 16 + fields + (-fields & 7) + rest.readUInt32LE(4);
        if (rest.length < size) return;
        const message = decode(rest.subarray(0, size));
        rest = rest.subarray(size);
        if (message.member === 'Hello') socket.write(encode('reply', 1, { replyTo: message.serial }, 's', [':1.1'])); else heard.push(message);
      }
    });
    resolve(socket);
  }));
  const bus = await Bus.connect(`unix:path=${folder}/bus`), socket = await other;
  const until = async ready => { for (const stop = Date.now() + 5000; !ready();) { assert(Date.now() < stop, 'nothing came'); await new Promise(resolve => setTimeout(resolve, 5)); } };
  const ask = serial => socket.write(encode('call', serial, { path: '/a', interface: 'a.b', member: 'C' }));
  // An answer that its type has no room for, such as the place of something very far away.
  bus.answer = () => ['i', [1e10]];
  ask(7);
  await until(() => heard.length === 1);
  assert.deepEqual([heard[0].kind, heard[0].replyTo, heard[0].error], ['error', 7, 'org.freedesktop.DBus.Error.Failed']);
  // A kind of message that isn't known is no reply.
  let settled = false;
  const waiting = bus.call('a.b', '/a', 'a.b', 'Wait').then(body => { settled = true; return body; });
  await until(() => heard.length === 2);
  const strange = encode('reply', 2, { replyTo: heard[1].serial }, 's', ['no']);
  strange[1] = 9;
  socket.write(strange);
  bus.answer = () => ['s', ['fine']];
  ask(8);
  await until(() => heard.length === 3);
  assert.deepEqual([settled, heard[2].body], [false, ['fine']]);
  socket.write(encode('reply', 3, { replyTo: heard[1].serial }, 's', ['yes']));
  assert.deepEqual(await waiting, ['yes']);
  // What isn't D-Bus ends the connection, and what waited for it.
  const last = bus.call('a.b', '/a', 'a.b', 'Wait');
  socket.write(Buffer.alloc(32, 0xff));
  await assert.rejects(last, /the bus has gone/);
  assert(bus.closed);
} finally { server.close(); await rm(folder, { recursive: true, force: true }); }

// Only buses of this machine.
assert.equal(socketPath('unix:path=/run/a%20b/bus,guid=0f'), '/run/a b/bus');
assert.equal(socketPath('tcp:host=127.0.0.1,port=1;unix:abstract=/tmp/x'), '\0/tmp/x');
for (const address of ['', 'tcp:host=127.0.0.1,port=1', 'unixexec:path=/bin/sh', 'unix:runtime=yes', '/run/bus']) assert.throws(() => socketPath(address), /not the address of a bus on this machine/, address);

// The protocol's numbers at the ends of each list, from atspi-constants.h.
assert.deepEqual([ROLES.PUSH_BUTTON, ROLES.LANDMARK, ROLES.SWITCH, STATES.VISIBLE, STATES.READ_ONLY, RELATIONS.LABELLED_BY, RELATIONS.ERROR_FOR], [43, 110, 130, 30, 43, 2, 22]);
console.log('atspi-protocol: passed');
