// Preloaded into the Node host next to wpt-hosts.mjs. The native host applies
// KS_FIXTURE_PROXY itself; for this one the same rules are applied here.
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';

const rules = process.env.KS_FIXTURE_PROXY.split(',').map(rule => {
  const [, below, name, port, proxy] = /^(\*\.)?([^=:]+)(?::(\d+))?=(.+)$/.exec(rule);
  return { below: !!below, name, port, proxy: new URL(proxy) };
});
const proxyFor = (host, port) => rules.find(r => (!r.port || r.port === String(port)) &&
  (r.below ? host.endsWith('.' + r.name) : host === r.name))?.proxy;
const portOf = url => url.port || (url.protocol === 'https:' ? '443' : '80');
const DIRECT = Symbol('straight to the proxy');

// A proxy answers plain requests itself.
const request = http.request;
http.request = (url, options, done) => {
  const proxy = url instanceof URL && proxyFor(url.hostname, portOf(url));
  if (!proxy) return request(url, options, done);
  const { request: ask } = proxy.protocol === 'https:' ? https : { request };
  return ask({ ...options, headers: { Host: url.host, ...options.headers }, host: proxy.hostname, port: portOf(proxy),
    path: url.href.slice(0, url.href.length - url.hash.length), [DIRECT]: true }, done);
};

// For HTTPS and sockets it connects to the server. The caller gets a connection to
// a relay that has already asked for that, so TLS and its checks stay with the caller.
function tunnel(proxy, authority, client) {
  const to = (proxy.protocol === 'https:' ? tls : net).connect({ host: proxy.hostname, port: portOf(proxy), servername: proxy.hostname, [DIRECT]: true });
  let said = Buffer.alloc(0);
  const read = data => {
    said = Buffer.concat([said, data]);
    const end = said.indexOf('\r\n\r\n');
    if (end < 0) return;
    to.off('data', read);
    if (end + 4 !== said.length || !/^HTTP\/1\.\d 2\d\d /.test(said.latin1Slice())) return client.destroy();
    client.pipe(to).pipe(client);
  };
  to.on('data', read);
  to.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`);
  for (const [one, other] of [[client, to], [to, client]]) {
    one.on('error', () => {});
    one.on('close', () => other.destroy());
  }
}
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const list = Array.isArray(args[0]) ? args[0] : args, options = list[0];
  const proxy = options?.host && !options.path && !options[DIRECT] && proxyFor(options.host, options.port);
  if (!proxy) return connect.apply(this, args);
  const relay = net.createServer(client => { relay.close(); tunnel(proxy, `${options.host}:${options.port}`, client); });
  relay.listen(0, '127.0.0.1', () => {
    list[0] = { ...options, host: '127.0.0.1', port: relay.address().port, [DIRECT]: true };
    connect.apply(this, args);
  });
  return this;
};
