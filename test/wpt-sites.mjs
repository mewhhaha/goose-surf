// The names that web-platform-tests gives its server, and what its proxy
// auto-configuration (PAC) files stand for as rules of KS_FIXTURE_PROXY.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// tools/wpt-shards.py reads the same file. Of WPT's names it leaves out those
// that are two levels deep, which nothing that runs with these needs.
const sites = JSON.parse(readFileSync(new URL('./wpt-sites.json', import.meta.url), 'utf8'));
export const { host: HOST, names: NAMES } = sites;

// No host runs a PAC script. Each one that the pin has was read and written down
// as rules, together with the digest of what was read. Where a script sends every
// request to its proxy, the rules do so for the names that fixtures use, and
// any other name stays out of reach.
export function proxyRules(checkout, pac) {
  if (!Object.hasOwn(sites.pac, pac)) throw new Error('No reviewed proxy rules for ' + pac);
  const { sha256, proxy, hosts } = sites.pac[pac];
  if (createHash('sha256').update(readFileSync(join(checkout, pac))).digest('hex') !== sha256)
    throw new Error(pac + ' is not the reviewed file');
  return { pac, sha256, proxy, rules: hosts.map(host => `${host}=${proxy}`) };
}

// WPT's manifest gives a test its flags (tools/manifest/item.py), and wptrunner
// picks the server by them (server_protocol in wpttest.py). They are in the name of
// the file or in the query. Anything else in a URL means nothing.
const flagsOf = test => {
  const { pathname, searchParams } = new URL(test, 'http://' + HOST);
  return new Set([...pathname.split('/').at(-1).split('.').slice(1, -1), ...searchParams.getAll('wpt_flags')]);
};
export function protocolOf(test) {
  const flags = flagsOf(test);
  if (flags.has('websocket-h3')) return 'websocket-h3-https';
  if (flags.has('h2')) return 'h2';
  return ['https', 'serviceworker', 'serviceworker-module'].some(flag => flags.has(flag)) ? 'https' : 'http';
}
// A test with this flag comes from the www subdomain.
export const subdomainOf = test => flagsOf(test).has('www') ? 'www.' : '';
