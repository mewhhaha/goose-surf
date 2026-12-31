// A certificate authority for local HTTPS fixtures, made anew for every run and
// kept in memory. The options of issue() also make certificates that are wrong
// in one way, for the checks that such a certificate is refused.
import { createSign, generateKeyPairSync, randomBytes } from 'node:crypto';
import { isIPv6 } from 'node:net';

const der = (tag, ...parts) => {
  const body = Buffer.concat(parts.map(p => Buffer.from(p))), n = body.length;
  const size = n < 128 ? [n] : n < 256 ? [129, n] : [130, n >> 8, n & 255];
  return Buffer.concat([Buffer.from([tag, ...size]), body]);
};
const list = (...parts) => der(48, ...parts);
const oid = text => {
  const [a, b, ...rest] = text.split('.').map(Number), bytes = [40 * a + b];
  for (const v of rest) {
    const part = [v & 127];
    for (let r = v >>> 7; r; r >>>= 7) part.unshift(128 | (r & 127));
    bytes.push(...part);
  }
  return der(6, bytes);
};
const name = text => list(der(49, list(oid('2.5.4.3'), der(12, text))));
const time = date => der(24, date.toISOString().replace(/[-:T]|\.\d+/g, ''));
const address = ip => isIPv6(ip) ? Buffer.concat([Buffer.alloc(15), Buffer.from([1])]) : Buffer.from(ip.split('.').map(Number));
const pem = (kind, bytes) => `-----BEGIN ${kind}-----\n${bytes.toString('base64').replace(/.{64}/g, '$&\n').trimEnd()}\n-----END ${kind}-----\n`;
const ALGORITHMS = {
  ec: { sha256: list(oid('1.2.840.10045.4.3.2')), sha1: list(oid('1.2.840.10045.4.1')) },
  rsa: { sha256: list(oid('1.2.840.113549.1.1.11'), der(5)), sha1: list(oid('1.2.840.113549.1.1.5'), der(5)) },
};
const DAY = 86400000;
export const EXTENSIONS = { usage: '2.5.29.15', names: '2.5.29.17', constraints: '2.5.29.19', purposes: '2.5.29.37' };
export const extension = (id, value, critical = false) => list(oid(id), critical ? der(1, [255]) : [], der(4, value));

const pair = type => type === 'rsa'
  ? generateKeyPairSync('rsa', { modulusLength: 2048 }) : generateKeyPairSync('ec', { namedCurve: 'P-256' });
const certificate = ({ subject, issuer, signer, key, from, until, extensions, hash = 'sha256', damage }) => {
  const kind = signer.asymmetricKeyType, algorithm = ALGORITHMS[kind][hash];
  const serial = randomBytes(16);
  serial[0] = serial[0] & 127 | 64;
  const body = list(der(160, der(2, [2])), der(2, serial), algorithm, name(issuer), list(time(from), time(until)), name(subject),
    key.export({ type: 'spki', format: 'der' }), der(163, list(...extensions)));
  const signature = createSign(hash).update(body).sign(signer);
  if (damage) signature[signature.length - 1] ^= 1;
  return pem('CERTIFICATE', list(body, algorithm, der(3, [0], signature)));
};

// `pem` holds the authority's own certificate, issue() signs one for a server.
export function fixtureAuthority({ type = 'ec', subject = 'Goose Surf fixture CA', from = new Date(Date.now() - DAY), until = new Date(Date.now() + DAY), authority = true } = {}) {
  const keys = pair(type);
  const own = certificate({ subject, issuer: subject, signer: keys.privateKey, key: keys.publicKey, from, until, extensions: [
    extension(EXTENSIONS.constraints, list(authority ? der(1, [255]) : []), true), extension(EXTENSIONS.usage, der(3, [1, 6]), true)] });
  return { pem: own, issue({ dns = ['localhost'], ips = ['127.0.0.1', '::1'], common = 'fixture', type = 'ec', from = new Date(Date.now() - DAY),
    until = new Date(Date.now() + DAY), ca = false, purposes = ['1.3.6.1.5.5.7.3.1'], usage = 128, more = [], ...rest } = {}) {
    const mine = pair(type), names = [...dns.map(n => der(130, n)), ...ips.map(ip => der(135, address(ip)))];
    const cert = certificate({ subject: common, issuer: subject, signer: keys.privateKey, key: mine.publicKey, from, until, ...rest, extensions: [
      extension(EXTENSIONS.constraints, list(ca ? der(1, [255]) : []), true),
      extension(EXTENSIONS.usage, der(3, [31 - Math.clz32(usage & -usage), usage]), true),
      extension(EXTENSIONS.purposes, list(...purposes.map(oid))),
      ...(names.length ? [extension(EXTENSIONS.names, list(...names))] : []), ...more] });
    return { cert, key: mine.privateKey.export({ type: 'pkcs8', format: 'pem' }) };
  } };
}
