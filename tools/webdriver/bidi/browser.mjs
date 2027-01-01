// The browser module: user contexts, client windows and downloads.
// https://w3c.github.io/webdriver-bidi/#module-browser
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promptHandlers, proxy } from '../capabilities.mjs';
import { become, rect } from '../windows.mjs';
import { boolean, fail, integer, invalid, list, maybe, nullable, one, string, unsigned, unsupported, variant } from './protocol.mjs';

export class BrowserModule {
  // By user context: the browser's own name for it, and its prompt handlers.
  #contexts = new Map(); #fronts = []; #downloads = new Map(); #everywhere = null; #folder = null;
  constructor(bidi) { this.bidi = bidi; }
  async start(browserContextId) {
    this.#contexts.set('default', { id: browserContextId, handlers: {} });
    await this.#download('default');
  }
  end() { if (this.#folder) rmSync(this.#folder, { recursive: true, force: true }); }

  // ---------------------------------------------------------- user contexts
  userContext(id) { return this.#contexts.get(id) ?? fail('no such user context', `no user context ${id}`); }
  named(browserContextId) { return [...this.#contexts].find(([, it]) => it.id === browserContextId)?.[0] ?? browserContextId; }
  list() { return { userContexts: [...this.#contexts.keys()].map(userContext => ({ userContext })) }; }
  async create({ acceptInsecureCerts, proxy: through, unhandledPromptBehavior: handlers = {} }) {
    if (acceptInsecureCerts) throw unsupported('certificates are always checked');
    if (through && through.proxyType !== 'direct') throw unsupported('no proxy can be used');
    const { browserContextId } = await this.bidi.session.cdp.send('Target.createBrowserContext');
    this.#contexts.set(browserContextId, { id: browserContextId, handlers });
    await this.#download(browserContextId);
    return { userContext: browserContextId };
  }
  async remove({ userContext }) {
    if (userContext === 'default') throw invalid('the default user context cannot be removed');
    const { id } = this.userContext(userContext), { session } = this.bidi;
    this.#contexts.delete(userContext);
    this.#downloads.delete(userContext);
    const tabs = [...session.tabs.values()].filter(tab => tab.userContext === userContext);
    await session.cdp.send('Target.disposeBrowserContext', { browserContextId: id });
    for (const tab of tabs) await tab.until(() => tab.closed, 10000);
  }
  // Which handler a prompt gets: its user context's, then the session's.
  handler(tab, type) {
    const name = type === 'beforeunload' ? 'beforeUnload' : type, own = this.#contexts.get(tab.userContext)?.handlers ?? {}, { handlers: all } = this.bidi;
    const said = own[name] ?? own.default ?? (typeof all === 'string' ? all : all[name] ?? all.default);
    const how = said ?? { beforeUnload: 'accept', file: 'ignore' }[name] ?? 'dismiss';
    return how === 'ignore' ? 'ignore' : how.startsWith('accept') ? 'accept' : 'dismiss';
  }

  // -------------------------------------------------------- client windows
  // The window of a page that came to the front is the active one, and that
  // page is the one that it shows.
  front(tab) { this.#fronts = [tab, ...this.#fronts.filter(it => it !== tab)]; }
  behind(tab) { this.#fronts = [...this.#fronts.filter(it => it !== tab), tab]; }
  attached(tab) { this.front(tab); }
  detached(tab) { this.#fronts = this.#fronts.filter(it => it !== tab); }
  #shown(id) { return this.#fronts.find(tab => tab.window === id); }
  #info(tab) { return { active: tab === this.#fronts[0], clientWindow: tab.window, state: tab.state, ...rect(tab) }; }
  windows() {
    const ids = new Set(this.bidi.tabs.map(tab => tab.window));
    return { clientWindows: [...ids].map(id => this.#info(this.#shown(id))) };
  }
  async setState({ clientWindow, state, ...size }) {
    const tab = this.#shown(clientWindow) ?? fail('no such client window', `no client window ${clientWindow}`);
    const from = tab.state === 'normal' ? rect(tab) : tab.restored;
    await become(tab, state, state === 'normal' ? { ...from, ...size } : undefined);
    return this.#info(tab);
  }

  // -------------------------------------------------------------- downloads
  // What a page downloads goes to a folder of this session unless a client
  // says otherwise.
  async #download(userContext) {
    const how = this.#downloads.get(userContext) ?? this.#everywhere ?? { type: 'allowed', destinationFolder: this.#folder ??= mkdtempSync(join(tmpdir(), 'goose-surf-downloads-')) };
    await this.bidi.session.cdp.send('Browser.setDownloadBehavior', {
      browserContextId: this.#contexts.get(userContext).id, eventsEnabled: true, ...how.type === 'allowed' ? { behavior: 'allow', downloadPath: how.destinationFolder } : { behavior: 'deny' },
    });
  }
  async setDownloads({ downloadBehavior, userContexts }) {
    for (const id of userContexts ?? []) this.userContext(id);
    if (!userContexts) this.#everywhere = downloadBehavior;
    else for (const id of userContexts) { if (downloadBehavior) this.#downloads.set(id, downloadBehavior); else this.#downloads.delete(id); }
    for (const id of userContexts ?? this.#contexts.keys()) await this.#download(id);
  }
}

// Of a manual proxy, the version of SOCKS and its host come together.
const through = value => {
  const { proxyType, socksProxy, socksVersion, proxyAutoconfigUrl } = proxy(value);
  if (proxyType === 'manual' && (socksProxy === undefined) !== (socksVersion === undefined)) throw invalid('socksProxy and socksVersion come together');
  if (proxyType === 'pac' && proxyAutoconfigUrl === undefined) throw invalid('proxyAutoconfigUrl is missing');
  return value;
};
const states = one('fullscreen', 'maximized', 'minimized', 'normal');
export default {
  'browser.close': { run: (bidi, params, connection, after) => { after(() => bidi.session.end()); } },
  'browser.createUserContext': { params: { acceptInsecureCerts: maybe(boolean), proxy: maybe(through), unhandledPromptBehavior: maybe(promptHandlers) }, run: (bidi, params) => bidi.browser.create(params) },
  'browser.getClientWindows': { run: bidi => bidi.browser.windows() },
  'browser.getUserContexts': { run: bidi => bidi.browser.list() },
  'browser.removeUserContext': { params: { userContext: string }, run: (bidi, params) => bidi.browser.remove(params) },
  'browser.setClientWindowState': {
    params: { clientWindow: string, state: states, x: maybe(integer()), y: maybe(integer()), width: maybe(unsigned), height: maybe(unsigned) },
    run: (bidi, params) => bidi.browser.setState(params),
  },
  'browser.setDownloadBehavior': {
    params: { downloadBehavior: nullable(variant('type', { allowed: { destinationFolder: string }, denied: {} })), userContexts: maybe(list(string, 1)) },
    run: (bidi, params) => bidi.browser.setDownloads(params),
  },
};
