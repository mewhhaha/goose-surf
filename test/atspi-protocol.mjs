// The D-Bus messages of the AT-SPI provider, without a bus.
import assert from 'node:assert/strict';
import { Variant, decode, encode, socketPath } from '../tools/atspi/dbus.mjs';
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
const big = Buffer.from([0x42, 2, 0, 1, 0, 0, 0, 8, 0, 0, 0, 5, 0, 0, 0, 15, 5, 1, 0x75, 0, 0, 0, 0, 3, 8, 1, 0x67, 0, 2, 0x69, 0x6e, 0, 0xff, 0xff, 0xff, 0xfe, 0, 9, 0, 0]);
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

// Only buses of this machine.
assert.equal(socketPath('unix:path=/run/a%20b/bus,guid=0f'), '/run/a b/bus');
assert.equal(socketPath('tcp:host=127.0.0.1,port=1;unix:abstract=/tmp/x'), '\0/tmp/x');
for (const address of ['', 'tcp:host=127.0.0.1,port=1', 'unixexec:path=/bin/sh', 'unix:runtime=yes', '/run/bus']) assert.throws(() => socketPath(address), /not the address of a bus on this machine/, address);

// The protocol's numbers at the ends of each list, from atspi-constants.h.
assert.deepEqual([ROLES.PUSH_BUTTON, ROLES.LANDMARK, ROLES.SWITCH, STATES.VISIBLE, STATES.READ_ONLY, RELATIONS.LABELLED_BY, RELATIONS.ERROR_FOR], [43, 110, 130, 30, 43, 2, 22]);
console.log('atspi-protocol: passed');
