// Preloaded into the Node host that the WebDriver tool starts. Names of the
// designated fixture origins resolve to this machine; no other name resolves
// and no connection leaves loopback or goes to a port outside the list. The
// socket of the host's own engine is the one exception.
import dns from 'node:dns';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const origins = JSON.parse(process.env.KS_WEBDRIVER_ORIGINS || '[]');
const LOOPBACK = /^(127(?:\.\d{1,3}){3}|::1|\[::1\]|localhost)$/;
const known = (host, port) => !/(^|\.)nonexistent\./.test(host) && origins.some(o =>
  (o.host.startsWith('*.') ? host.endsWith(o.host.slice(1)) : host === o.host) && (port === undefined || Number(port) === o.port));
const ENGINE = join(tmpdir(), 'ks-engine-');
const engine = path => typeof path === 'string' && path.startsWith(ENGINE) && /^\w+\/engine$/.test(path.slice(ENGINE.length));
const refusal = (host, code, call) => Object.assign(new Error(`${call} ${code} ${host}: not a designated fixture origin`), { code, syscall: call, hostname: host });

dns.lookup = (name, options, done) => {
  if (typeof options === 'function') [options, done] = [{}, options];
  const host = String(name).toLowerCase().replace(/\.$/, '');
  if (!LOOPBACK.test(host) && !known(host)) { process.nextTick(done, refusal(host, 'ENOTFOUND', 'getaddrinfo')); return; }
  const address = host === '::1' || host === '[::1]' ? { address: '::1', family: 6 } : { address: LOOPBACK.test(host) && net.isIP(host) ? host : '127.0.0.1', family: 4 };
  if (options?.all) process.nextTick(done, null, [address]);
  else process.nextTick(done, null, address.address, address.family);
};

const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const [first] = Array.isArray(args[0]) ? args[0] : args;
  const options = first && typeof first === 'object' ? first : typeof args[0] === 'string' && !/^\d+$/.test(args[0]) ? { path: args[0] } : { port: args[0], host: typeof args[1] === 'string' ? args[1] : 'localhost' };
  const host = String(options.host ?? 'localhost').toLowerCase().replace(/\.$/, '');
  if (engine(options.path)) return connect.apply(this, args);
  if (options.path != null || !known(host, options.port)) {
    process.nextTick(() => this.destroy(refusal(options.path ?? `${host}:${options.port}`, 'EACCES', 'connect')));
    return this;
  }
  return connect.apply(this, args);
};
