// A browser context's cookies.

const domainMatches = (host, cookie) =>
  cookie.hostOnly ? host === cookie.domain : host === cookie.domain || host.endsWith('.' + cookie.domain);
const pathMatches = (path, cookie) =>
  path === cookie.path || (path.startsWith(cookie.path) && (cookie.path.endsWith('/') || path[cookie.path.length] === '/'));
const defaultPath = path => {
  const i = path.lastIndexOf('/');
  return i <= 0 ? '/' : path.slice(0, i);
};
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
// The seconds that a cookie's date names, always in UTC, or null when it is
// none. Each part is the first token that looks like it.
// https://httpwg.org/specs/rfc6265.html#cookie-dates
const cookieDate = text => {
  let time, day, month, year;
  for (const token of text.split(/[\t\x20-\x2f\x3b-\x40\x5b-\x60\x7b-\x7e]+/)) {
    let m;
    if (!time && (m = /^(\d{1,2}):(\d{1,2}):(\d{1,2})(?!\d)/.exec(token))) time = m.slice(1).map(Number);
    else if (day === undefined && (m = /^(\d{1,2})(?!\d)/.exec(token))) day = Number(m[1]);
    else if (month === undefined && MONTHS.includes(token.slice(0, 3).toLowerCase())) month = MONTHS.indexOf(token.slice(0, 3).toLowerCase());
    else if (year === undefined && (m = /^(\d{2,4})(?!\d)/.exec(token))) year = Number(m[1]);
  }
  if (!time || day === undefined || month === undefined || year === undefined) return null;
  if (year < 100) year += year < 70 ? 2000 : 1900;
  const [hour, minute, second] = time;
  if (year < 1601 || hour > 23 || minute > 59 || second > 59) return null;
  const date = new Date(Date.UTC(year, month, day, hour, minute, second));
  // -1 stands for no date, so all that has long gone by is 0.
  return date.getUTCDate() === day ? Math.max(0, date.getTime() / 1000) : null;
};
// The key of what is stored under a top-level site: its scheme and domain.
export const partitionOf = href => new URL(href).protocol + site(href);
const describe = c => ({
  name: c.name, value: c.value, domain: c.hostOnly ? c.domain : '.' + c.domain, path: c.path, expires: c.expires,
  size: c.name.length + c.value.length, httpOnly: c.httpOnly, secure: c.secure, session: c.expires === -1, ...(c.sameSite ? { sameSite: c.sameSite } : {}),
  priority: 'Medium', sourceScheme: c.secure ? 'Secure' : 'NonSecure', sourcePort: -1,
  ...c.partition && { partitionKey: { topLevelSite: c.partition.replace(':', '://'), hasCrossSiteAncestor: false } },
});
const isSecure = url => url.protocol === 'https:' || url.hostname === 'localhost' || url.hostname === '127.0.0.1';

export class CookieJar {
  #cookies = [];
  empty = true;

  #live() {
    const now = Date.now() / 1000;
    this.#cookies = this.#cookies.filter(c => c.expires === -1 || c.expires > now);
    this.empty = this.#cookies.length === 0;
    return this.#cookies;
  }

  #put(cookie) {
    this.#cookies = this.#cookies.filter(c => !(c.name === cookie.name && c.domain === cookie.domain && c.path === cookie.path && c.partition === cookie.partition));
    if (cookie.expires === -1 || cookie.expires > Date.now() / 1000) this.#cookies.push(cookie);
    this.empty = this.#cookies.length === 0;
  }

  // Applies a Set-Cookie header, or an assignment to document.cookie.
  setHeader(href, header, fromScript = false) {
    const url = new URL(href);
    if (!/^https?:$/.test(url.protocol)) return;
    const [pair, ...attributes] = header.split(';');
    const i = pair.indexOf('=');
    const cookie = {
      name: (i < 0 ? '' : pair.slice(0, i)).trim(), value: (i < 0 ? pair : pair.slice(i + 1)).trim(),
      domain: url.hostname, hostOnly: true, path: defaultPath(url.pathname), expires: -1, httpOnly: false, secure: false, sameSite: undefined,
    };
    let maxAge = null;
    for (const a of attributes) {
      const j = a.indexOf('=');
      const key = (j < 0 ? a : a.slice(0, j)).trim().toLowerCase();
      const value = j < 0 ? '' : a.slice(j + 1).trim();
      if (key === 'domain' && value) {
        const domain = value.replace(/^\./, '').toLowerCase();
        if (url.hostname !== domain && !url.hostname.endsWith('.' + domain)) return;
        // a bare top-level domain would leak across sites
        if (!domain.includes('.') && domain !== url.hostname) return;
        cookie.domain = domain;
        cookie.hostOnly = false;
      } else if (key === 'path' && value.startsWith('/')) cookie.path = value;
      else if (key === 'max-age' && /^-?\d+$/.test(value)) maxAge = Number(value);
      else if (key === 'expires') cookie.expires = cookieDate(value) ?? cookie.expires;
      else if (key === 'secure') cookie.secure = true;
      else if (key === 'httponly') cookie.httpOnly = true;
      else if (key === 'samesite' && /^(strict|lax|none)$/i.test(value)) cookie.sameSite = value[0].toUpperCase() + value.slice(1).toLowerCase();
    }
    if (maxAge !== null) cookie.expires = maxAge <= 0 ? 0 : Date.now() / 1000 + maxAge;
    if (fromScript && (cookie.httpOnly || this.#live().some(c => c.httpOnly && c.name === cookie.name && c.domain === cookie.domain && c.path === cookie.path))) return;
    if (cookie.secure && !isSecure(url)) return;
    this.#put(cookie);
  }

  // Applies a CDP CookieParam; false when it is incomplete.
  setParam(p) {
    let url = null;
    try { url = p.url ? new URL(p.url) : null; } catch { return false; }
    const domain = p.domain || url?.hostname;
    if (!p.name && !p.value || !domain) return false;
    // One with a partition is only for pages of the top-level site named in it.
    const top = p.partitionKey?.topLevelSite;
    if (top !== undefined && !/^https?:/.test(top)) return false;
    this.#put({
      name: p.name, value: String(p.value), domain: domain.replace(/^\./, ''), hostOnly: !p.domain || !p.domain.startsWith('.') && !url,
      path: p.path || (url ? defaultPath(url.pathname) : '/'), expires: p.expires === undefined || p.expires < 0 ? -1 : p.expires,
      httpOnly: !!p.httpOnly, secure: p.secure ?? url?.protocol === 'https:', sameSite: p.sameSite, ...top && { partition: partitionOf(top) },
    });
    return true;
  }

  // `partition` tells the key of the page that asks, when one is needed.
  #for(href, partition) {
    const url = new URL(href);
    let top;
    return this.#live().filter(c => (!c.partition || c.partition === (top ??= partition?.())) && domainMatches(url.hostname, c) && pathMatches(url.pathname, c) && (!c.secure || isSecure(url)))
      .sort((a, b) => b.path.length - a.path.length);
  }
  // The Cookie header of a request made from `fromSite` (a URL, or null for a user's own navigation).
  header(href, from = null, topLevel = false, partition) {
    if (this.#cookies.length === 0) return '';
    const same = from === null || site(href) === site(from);
    return this.#for(href, partition).filter(c => same || c.sameSite === 'None' || (topLevel && c.sameSite !== 'Strict')).map(c => (c.name ? `${c.name}=${c.value}` : c.value)).join('; ');
  }
  // What there is to know of the cookies in such a header.
  sent(href, header, partition) {
    const pairs = header.split('; ');
    return this.#for(href, partition).filter(c => pairs.includes(c.name ? `${c.name}=${c.value}` : c.value)).map(c => ({ blockedReasons: [], cookie: describe(c) }));
  }
  // [name, value] pairs that scripts on the page may read.
  forScript(href, partition) {
    if (this.#cookies.length === 0 || !/^https?:/.test(href)) return [];
    return this.#for(href, partition).filter(c => !c.httpOnly).map(c => [c.name, c.value]);
  }

  list(urls = null, partition) {
    const all = urls ? [...new Set(urls.filter(u => /^https?:/.test(u)).flatMap(u => this.#for(u, partition)))] : this.#live();
    return all.map(describe);
  }

  remove({ name, url, domain, path, partitionKey }) {
    const partition = partitionKey && partitionOf(partitionKey.topLevelSite);
    const host = domain ? domain.replace(/^\./, '') : url ? new URL(url).hostname : null;
    this.#cookies = this.#cookies.filter(c => !(c.name === name && (!host || c.domain === host || host.endsWith('.' + c.domain)) && (!path || c.path === path) && (!partitionKey || c.partition === partition)));
    this.empty = this.#cookies.length === 0;
  }
  clearOrigin(origin) {
    if (!origin || origin === '*') { this.clear(); return; }
    let url;
    try { url = new URL(origin); } catch { return; }
    const host = url.hostname;
    const secure = isSecure(url);
    this.#cookies = this.#cookies.filter(c => !(domainMatches(host, c) && (!c.secure || secure)));
    this.empty = this.#cookies.length === 0;
  }
  clear() { this.#cookies = []; this.empty = true; }
}

// Registrable domain, approximately: the last two labels (three with trailing dot).
export const site = href => {
  const { protocol, hostname } = new URL(href);
  if (!/^https?:$/.test(protocol)) return href;
  if (/^[\d.]+$|:/.test(hostname)) return hostname;
  const parts = hostname.split('.');
  return parts.slice(hostname.endsWith('.') ? -3 : -2).join('.');
};
