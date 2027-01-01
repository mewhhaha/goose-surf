// The storage module: the cookies of a user context.
// https://w3c.github.io/webdriver-bidi/#module-storage
import { boolean, bytes, invalid, fail, maybe, object, one, string, unsigned, variant } from './protocol.mjs';

// The names of the ways to treat other sites, here and in the browser.
const SAME_SITE = { strict: 'Strict', lax: 'Lax', none: 'None' };
export const cookieOut = c => ({
  domain: c.domain, httpOnly: c.httpOnly, name: c.name, path: c.path, sameSite: c.sameSite?.toLowerCase() ?? 'default', secure: c.secure,
  size: Buffer.byteLength(c.name) + Buffer.byteLength(c.value), value: { type: 'string', value: c.value }, ...c.expires >= 0 && { expiry: Math.floor(c.expires) },
});

export class StorageModule {
  constructor(bidi) { this.bidi = bidi; }
  // Where to look: a user context, and which of its cookies are there. Some
  // are kept for one top-level site only (`site`).
  #partition(partition = {}) {
    if (partition.type === 'context') {
      const frame = this.bidi.frame(partition.context), { tab } = frame, site = siteOf(tab.main.url);
      // A frame of another site than the page, or inside of one, has only the
      // cookies that other sites may have.
      let foreign = false;
      for (let at = frame; at.parent; at = at.parent) foreign ||= ![undefined, site].includes(siteOf(at.url));
      return {
        key: { userContext: tab.userContext }, browserContextId: this.bidi.browser.userContext(tab.userContext).id,
        has: it => it.partitionKey ? site === undefined || schemeful(it.partitionKey.topLevelSite) === site : !foreign || it.sameSite === 'None',
      };
    }
    const { userContext = 'default', sourceOrigin } = partition, { id: browserContextId } = this.bidi.browser.userContext(userContext);
    if (sourceOrigin === undefined) return { key: { userContext }, browserContextId };
    if (!URL.canParse(sourceOrigin) || !/^https?:$/.test(new URL(sourceOrigin).protocol)) throw invalid(`${sourceOrigin} is not an origin with cookies`);
    // The cookies of the origin itself are kept for no site.
    const site = schemeful(sourceOrigin), { hostname } = new URL(sourceOrigin);
    return {
      key: { userContext, sourceOrigin }, browserContextId, partitionKey: { topLevelSite: sourceOrigin, hasCrossSiteAncestor: false },
      has: it => it.partitionKey ? schemeful(it.partitionKey.topLevelSite) === site : it.domain === hostname || it.domain[0] === '.' && `.${hostname}`.endsWith(it.domain),
    };
  }
  async #cookies({ browserContextId, has = () => true }, filter = {}) {
    const { cookies } = await this.bidi.session.cdp.send('Storage.getCookies', { browserContextId });
    return cookies.filter(has).filter(it => {
      const cookie = cookieOut(it);
      return Object.entries(filter).every(([key, wanted]) => key === 'value' ? wanted.equals(Buffer.from(it.value)) : cookie[key] === wanted);
    });
  }
  async get({ filter, partition }) {
    const at = this.#partition(partition);
    return { cookies: (await this.#cookies(at, filter)).map(cookieOut), partitionKey: at.key };
  }
  #set({ browserContextId }, cookies) { return this.bidi.session.cdp.send('Storage.setCookies', { browserContextId, cookies }); }
  async set({ cookie: { value, expiry, sameSite, ...cookie }, partition }) {
    const at = this.#partition(partition), text = value.toString();
    if (!Buffer.from(text).equals(value) || CONTROL.test(cookie.name + text) || Buffer.byteLength(cookie.name) + value.length > 4096) fail('unable to set cookie', 'the name or the value is not that of a cookie');
    if (!cookie.name && !text) fail('unable to set cookie', 'the cookie is empty');
    try {
      await this.#set(at, [{ path: '/', secure: false, ...cookie, value: text, ...expiry !== undefined && { expires: expiry }, ...SAME_SITE[sameSite] && { sameSite: SAME_SITE[sameSite] }, ...at.partitionKey && { partitionKey: at.partitionKey } }]);
    } catch (error) { fail('unable to set cookie', error.message); }
    return { partitionKey: at.key };
  }
  async delete({ filter, partition }) {
    const at = this.#partition(partition), cookies = await this.#cookies(at, filter);
    // One that is long out of date takes the place of each.
    if (cookies.length) await this.#set(at, cookies.map(({ name, value, domain, path, partitionKey }) => ({ name, value, domain, path, partitionKey, expires: 0 })));
    return { partitionKey: at.key };
  }
}
const CONTROL = /[\0-\x08\n-\x1f\x7f;]/;
const schemeful = origin => { const { protocol, hostname } = new URL(origin); return `${protocol}//${/^[\d.]+$|:/.test(hostname) ? hostname : hostname.split('.').slice(-2).join('.')}`; };
// The site of a document, which is that of the one around it for about:blank.
const siteOf = url => /^(about:|$)/.test(url) ? undefined : new URL(url).origin === 'null' ? 'null' : schemeful(new URL(url).origin);

const sameSite = one('strict', 'lax', 'none', 'default');
const cookie = { path: maybe(string), httpOnly: maybe(boolean), secure: maybe(boolean), sameSite: maybe(sameSite), expiry: maybe(unsigned) };
const partition = maybe(variant('type', { context: { context: string }, storageKey: { userContext: maybe(string), sourceOrigin: maybe(string) } }));
const filter = maybe(object({ ...cookie, name: maybe(string), value: maybe(bytes), domain: maybe(string), size: maybe(unsigned) }));
export default {
  'storage.deleteCookies': { params: { filter, partition }, run: (bidi, params) => bidi.storage.delete(params) },
  'storage.getCookies': { params: { filter, partition }, run: (bidi, params) => bidi.storage.get(params) },
  'storage.setCookie': { params: { cookie: object({ ...cookie, name: string, value: bytes, domain: string }), partition }, run: (bidi, params) => bidi.storage.set(params) },
};
