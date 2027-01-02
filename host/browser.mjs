import { Engine, matchesTargetFilter } from './engine.mjs';
// The browser of one CDP connection: its contexts, targets and sessions.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sceneAsset } from './encoding.mjs';
import { requestFilter } from './url-filter.mjs';
import { fixtureStores } from './storage-state.mjs';
import { CacheStore, OpfsStore } from './cache-store.mjs';
import { IndexedDatabases } from './indexeddb.mjs';
import { CookieJar, partitionOf } from './cookies.mjs';
import { HttpCache, Logins } from './network.mjs';
import { Page, USER_AGENT } from './page.mjs';
import { runJsShell } from './jsshell.mjs';
import { isBlank, newId } from './common.mjs';
import { PermissionGrants } from './emulation.mjs';

// Message ports that left the process they were made in: which engine each is
// in now, or what is waiting for it while it travels.
class Ports {
  #at = new Map();
  #held = new Map();
  post(data, engine) {
    if (data.out) { this.#at.delete(data.out); this.#held.set(data.out, data.queue.map(m => ({ id: data.out, data: m }))); }
    else if (data.in) {
      this.#at.set(data.in, engine);
      for (const m of this.#held.get(data.in) ?? []) engine.message('port', m);
      this.#held.delete(data.in);
    } else if (data.to) this.#send({ id: data.to, plain: data.plain, data: data.data, bytes: data.bytes });
    else if (data.closed) this.#send({ id: data.closed, closed: true });
    // the other end of a port that left may still be where it was made
    if (data.out && data.other) this.#at.set(data.other, engine);
  }
  release(engine) {
    for (const [id,owner] of this.#at) if (owner === engine) {
      this.#at.delete(id);
      this.#held.delete(id);
    }
  }
  #send(m) {
    const engine = this.#at.get(m.id);
    if (engine) { engine.message('port', m); return; }
    m.bytes?.keep?.();
    if (this.#held.has(m.id)) this.#held.get(m.id).push(m);
    else this.#held.set(m.id, [m]);
  }
}

// A window keeps its tab order when the selection changes. Closing the
// selected tab chooses its right-hand neighbor, or the last remaining tab.
// Of the windows of a context, one is the focused one. The others only show it
// where a client asked for that.
class Tabs {
  pages = [];
  active = null;
  minimized = false;
  focused = false;
  #turn = 0;
  static #turns = 0;
  constructor(id, windows) { this.id = id; this.windows = windows; }
  add(page) {
    this.pages.push(page);
    if (!page.background) this.#show(page);
  }
  activate(page) { this.#show(page); this.focus(); return {}; }
  #show(page) {
    this.minimized = false;
    if (page !== this.active) {
      this.active?.setBackground(true);
      this.active = page;
    }
    page.setBackground(false);
  }
  focus() {
    this.#turn = ++Tabs.#turns;
    for (const window of this.windows) if (window !== this) window.#focus(false);
    this.#focus(true);
  }
  #focus(focused) {
    if (this.focused === focused) return;
    const set = () => { this.focused = focused; };
    if (this.active) this.active.changeSight(set); else set();
  }
  // The window has closed: the one before it has the focus again.
  close() {
    this.windows.splice(this.windows.indexOf(this), 1);
    if (this.focused && this.windows.length) this.windows.reduce((a, b) => b.#turn > a.#turn ? b : a).focus();
  }
  // Not even the active page of a minimized window is in sight.
  minimize(minimized) {
    this.minimized = minimized;
    this.active?.setBackground(minimized);
  }
  remove(page) {
    const index = this.pages.indexOf(page);
    this.pages.splice(index, 1);
    if (this.active === page) {
      this.active = null;
      if (this.pages.length) this.#show(this.pages[Math.min(index, this.pages.length-1)]);
    }
  }
}

class Context {
  windows = [];
  ports = new Ports();
  cookies = new CookieJar();
  indexedDB = new IndexedDatabases();
  cacheStorage = new CacheStore();
  opfs = new OpfsStore();
  storageSite(page, url = page.main.site) { return partitionOf(url); }
  httpCache = new HttpCache();
  logins = new Logins();
  localStorage = new Map(); // origin -> items
  // Keep the bytes in the creating document or worker. Only reads from a
  // different engine need a trip through the host.
  #urls;
  // `key` tells opaque origins apart, which all read "null".
  blobURL(engine,origin,{url,revoke,csp},key) {
    if (!origin || origin === 'null' && !key || !url.startsWith('blob:'+origin+'/')) return;
    if (revoke) {
      const owner = this.#urls?.get(url)?.engine;
      if (!owner) return;
      this.#urls.delete(url);
      owner.blobURLs.delete(url);
      this.#blobPolicies.delete(url);
      if (engine !== owner) owner.fetched(-1,{revokeBlob:url});
    } else {
      (this.#urls ??= new Map()).set(url,{engine,key:origin === 'null' ? key : undefined});
      (engine.blobURLs ??= new Set()).add(url);
      if (csp) this.#blobPolicies.set(url,csp);
    }
  }
  releaseURLs(engine) {
    if (!engine.blobURLs) return;
    for (const url of engine.blobURLs) { this.#urls.delete(url); this.#blobPolicies.delete(url); }
    engine.blobURLs.clear();
  }
  // A document from such an address has the policies of the page that made it.
  #blobPolicies = new Map();
  blobPolicies(url) { url = url.split('#')[0]; return this.#urls?.has(url) ? this.#blobPolicies.get(url) ?? [] : null; }
  async readBlob(origin,request,key) {
    const url = request.url.split('#')[0];
    const made = this.#urls?.get(url), owner = made?.engine;
    if (owner && url.startsWith('blob:'+origin+'/') && (origin !== 'null' || made.key === key)) {
      owner.blobReads = (owner.blobReads || 0) + 1;
      const ranges = (request.headers || []).filter(([k])=>k.toLowerCase()==='range').map(([,v])=>v);
      const range = ranges.length ? ranges.join(', ') : undefined;
      try {
        const argument = {url:request.url,method:request.method || 'GET',range};
        const result = await owner.call('Host.call',{name:'blob',argument});
        const data = JSON.parse(result.json);
        if (data) return data;
      } catch {} // detached while reading
      finally { if (!--owner.blobReads && owner.closingAfterRead) owner.kill(); }
    }
    return {error:'blob not found'};
  }
  downloads = null;
  permissions = new PermissionGrants();
  constructor(id) { this.id = id; }
}

export class Browser {
  blockRequest = null;
  layoutMode = 'full';
  oneFocus = false; clientEvals = false;
  gpc = false; // whether the user asks sites not to sell or share data: Global Privacy Control
  renderer = {enabled:true, active:false, framesRendered:0, partialFramesRendered:0,
    relaunchCount:0, rendererWasmBytes:null, rendererWasmDeltaBytes:null, initialRes:null, partialRaster:true};
  #pages = new Map();
  #workers = new Map();
  #commonWorkers = new Set();
  #shells = new Set();
  #nextWindow = 1;
  #connectionId = newId();
  #contexts = new Map();
  #default = new Context(newId());
  #sceneHost;
  #sessions = new Map(); // sessionId -> page/worker, or null for the browser itself
  #autoAttach = new Map(); // browser session -> { wait, filter, flat }
  #automatic = new Map(); // child session -> auto-attach owner
  #wrapped = new Map(); // non-flattened child session -> parent session (or null)
  #discover = new Map(); // browser session (or null) -> { filter, announced }
  hasDiscover = false;
  #remoteLocations = [];
  #remoteTargets = new Map(); // targetId -> TargetInfo
  #remoteTimer = null;
  #remoteSeq = 0;
  #closed = false;

  constructor({ program, assets, send }) {
    this.program = program;
    this.assets = assets;
    this.write = send;
    this.#contexts.set(this.#default.id, this.#default);
  }

  isWrapped(id) { return this.#wrapped.has(id); }
  wrapMessage(message) {
    if (!this.#wrapped.size || !message?.sessionId || !this.#wrapped.has(message.sessionId)) return message;
    const sid = message.sessionId;
    const parent = this.#wrapped.get(sid);
    const inner = { ...message };
    delete inner.sessionId;
    const target = this.#sessions.get(sid);
    return this.wrapMessage({
      method: 'Target.receivedMessageFromTarget',
      params: { sessionId: sid, message: JSON.stringify(inner), ...(target ? { targetId: target.id } : {}) },
      ...(parent ? { sessionId: parent } : {}),
    });
  }
  send(message) { this.write(JSON.stringify(this.wrapMessage(message))); }
  // Changing the discovery filter applies to new announcements. Previously
  // announced targets still receive updates and a single destruction event.
  #notifyDiscovery(owner, subscription, method, params) {
    const {filter, announced} = subscription;
    const id = params.targetInfo?.targetId ?? params.targetId;
    if (method === 'Target.targetCreated') {
      if (announced.has(id) || !matchesTargetFilter(filter, params.targetInfo.type)) return;
      announced.add(id);
    } else {
      if (!announced.has(id)) return;
      if (method === 'Target.targetDestroyed') announced.delete(id);
    }
    this.send({ method, params, ...(owner ? { sessionId: owner } : {}) });
  }
  emit(method, params) {
    for (const [owner, sub] of this.#discover) this.#notifyDiscovery(owner, sub, method, params);
  }
  // A shared worker or a service worker is a target only for the clients that
  // name its type in an auto-attach filter. No other client hears of it.
  registerWorker(worker) {
    const { info } = worker;
    if (info.type === 'worker') {
      this.#workers.set(worker.id, worker);
      this.emit('Target.targetCreated', { targetInfo: info });
    } else this.#commonWorkers.add(worker);
    for (const [parent, sub] of this.#autoAttach) if (this.#names(sub.filter, info.type)) this.attach(worker, sub.wait, parent, true, sub.flat !== false);
  }
  #names(filter, type) { return Array.isArray(filter) && filter.some(e => e?.type === type) && matchesTargetFilter(filter, type); }
  unregisterWorker(worker) {
    if (this.#commonWorkers.delete(worker) || !this.#workers.delete(worker.id)) return;
    this.emit('Target.targetDestroyed', { targetId: worker.id });
  }
  registerJsShell(cleanup) { this.#shells.add(cleanup); }
  unregisterJsShell(cleanup) { this.#shells.delete(cleanup); }
  close() {
    this.#closed = true;
    clearTimeout(this.#remoteTimer);
    this.#remoteTimer = null;
    this.#remoteLocations = [];
    this.#remoteTargets.clear();
    for (const cleanup of [...this.#shells]) cleanup();
    this.#shells.clear();
    for (const c of this.#contexts.values()) { c.shared?.close(); c.services?.close(); c.httpCache.clear(); }
    for (const p of this.#pages.values()) p.close();
    this.#pages.clear();
  }
  #stopRemotePoll() {
    clearTimeout(this.#remoteTimer);
    this.#remoteTimer = null;
  }
  async #syncRemoteTargets(seq) {
    if (this.#closed || seq !== this.#remoteSeq) return;
    const locations = this.#remoteLocations.slice();
    const found = new Map();
    for (const { host, port } of locations) {
      if (this.#closed || seq !== this.#remoteSeq) return;
      const hostPart = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 2000);
      try {
        const r = await fetch(`http://${hostPart}:${port}/json/list`, { method: 'GET', headers: [], signal: ac.signal });
        if (!r.ok) { await r.body?.cancel(); continue; }
        const parts = [];
        if (r.body) for await (const chunk of r.body) parts.push(Buffer.from(chunk));
        const list = JSON.parse(Buffer.concat(parts).toString('utf8'));
        if (!Array.isArray(list)) continue;
        for (const item of list) {
          if (!item || typeof item !== 'object' || item.id == null) continue;
          const targetId = String(item.id);
          if (this.#pages.has(targetId) || found.has(targetId)) continue;
          found.set(targetId, {
            targetId,
            type: typeof item.type === 'string' ? item.type : 'page',
            title: typeof item.title === 'string' ? item.title : '',
            url: typeof item.url === 'string' ? item.url : '',
            attached: false,
            canAccessOpener: false,
          });
        }
      } catch {}
      finally { clearTimeout(timer); }
    }
    if (this.#closed || seq !== this.#remoteSeq) return;
    for (const [id, info] of found) {
      const prev = this.#remoteTargets.get(id);
      this.#remoteTargets.set(id, info);
      if (!prev) this.emit('Target.targetCreated', { targetInfo: info });
      else if (prev.title !== info.title || prev.url !== info.url || prev.type !== info.type)
        this.emit('Target.targetInfoChanged', { targetInfo: info });
    }
    for (const id of [...this.#remoteTargets.keys()]) {
      if (!found.has(id)) {
        this.#remoteTargets.delete(id);
        this.emit('Target.targetDestroyed', { targetId: id });
      }
    }
    if (this.#discover.size && this.#remoteLocations.length && seq === this.#remoteSeq && !this.#closed) {
      this.#stopRemotePoll();
      this.#remoteTimer = setTimeout(() => { this.#syncRemoteTargets(seq); }, 1000);
    }
  }
  async #setRemoteLocations(locations) {
    if (!Array.isArray(locations))
      throw Object.assign(new Error('locations must be an array'), { code: -32602 });
    const parsed = [], seen = new Set();
    for (const entry of locations) {
      if (!entry || typeof entry !== 'object' || typeof entry.host !== 'string' || !entry.host.trim() ||
          !Number.isInteger(entry.port) || entry.port < 1 || entry.port > 65535)
        throw Object.assign(new Error('Each remote location must have a host string and integer port 1-65535'), { code: -32602 });
      const host = entry.host.trim().toLowerCase();
      if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host))
        throw Object.assign(new Error(`Target.setRemoteLocations only supports loopback hosts under the local loading policy: ${entry.host}`), { code: -32000 });
      const key = `${host}:${entry.port}`;
      if (!seen.has(key)) { seen.add(key); parsed.push({ host, port: entry.port }); }
    }
    this.#stopRemotePoll();
    this.#remoteLocations = parsed;
    const seq = ++this.#remoteSeq;
    if (!parsed.length) {
      for (const id of [...this.#remoteTargets.keys()]) {
        this.#remoteTargets.delete(id);
        this.emit('Target.targetDestroyed', { targetId: id });
      }
      return {};
    }
    await this.#syncRemoteTargets(seq);
    return {};
  }

  #context(id) {
    if (!id) return this.#default;
    const c = this.#contexts.get(id);
    if (!c) throw new Error(`Failed to find browser context with id ${id}`);
    return c;
  }
  #page(id) {
    const p = this.#pages.get(id);
    if (!p) throw new Error('No target with given id found');
    return p;
  }
  #target(id) {
    const t = this.#pages.get(id) ?? this.#workers.get(id);
    if (!t) throw new Error('No target with given id found');
    return t;
  }
  #alreadyAutoAttached(target, owner) {
    for (const [sid, parent] of this.#automatic) {
      if (parent === owner && this.#sessions.get(sid) === target) return true;
    }
    return false;
  }
  // Goose represents each tab directly as a page target rather than wrapping
  // it in a separate tab target. Clients like Puppeteer exclude page targets
  // from browser-level auto-attach while allowing tab targets (`[{type:'page',
  // exclude:true}, {}]`) expecting to receive each tab via auto-attach.
  #matchesPageAutoAttach(filter) {
    return matchesTargetFilter(filter, 'page') || matchesTargetFilter(filter, 'tab');
  }
  // Starts a session with a page, or with a worker under a session of its page.
  attach(target, waiting = false, parent = null, automatic = false, flat = true) {
    const sessionId = newId();
    target.sessions.set(sessionId, new Set());
    if (parent) target.parents.set(sessionId, parent);
    this.#sessions.set(sessionId, target);
    if (automatic) this.#automatic.set(sessionId,parent);
    if (!flat) this.#wrapped.set(sessionId, parent);
    if (waiting) target.pauseStart(sessionId);
    this.send({ method: 'Target.attachedToTarget', params: { sessionId, targetInfo: target.info, waitingForDebugger: waiting }, ...(parent ? { sessionId: parent } : {}) });
    return sessionId;
  }
  #detachAutomatic(owner) {
    for (const [id,parent] of [...this.#automatic]) if (parent === owner) this.detach(id);
  }
  detach(sessionId) {
    const target = this.#sessions.get(sessionId);
    if (!this.#sessions.delete(sessionId)) return;
    this.#automatic.delete(sessionId);
    this.#autoAttach.delete(sessionId);
    this.#discover.delete(sessionId);
    this.hasDiscover = this.#discover.size > 0;
    this.#detachAutomatic(sessionId);
    for (const [child, owner] of this.#wrapped) if (owner === sessionId) this.detach(child);
    this.#wrapped.delete(sessionId);
    for (const q of this.#pages.values()) q.detachScene(sessionId);
    if (!target) return;
    const parent = target.parents?.get(sessionId);
    target.sessions.delete(sessionId);
    target.parents?.delete(sessionId);
    target.autoAttach?.delete(sessionId);
    target.detached?.(sessionId);
    this.send({ method: 'Target.detachedFromTarget', params: { sessionId, targetId: target.id }, ...(parent ? { sessionId: parent } : {}) });
  }
  #create(context, url, opening = {}) {
    const windows = context.windows;
    const tabs = opening.tabs || !opening.newWindow && windows[windows.length-1] || new Tabs(this.#nextWindow++, windows);
    if (!tabs.pages.length) windows.push(tabs);
    const background = !!opening.background && tabs.pages.length > 0;
    // One that opens behind another window has no focus.
    if (!tabs.focused && !(opening.background && windows.some(w => w.focused))) tabs.focus();
    const page = new Page(this, context, { ...opening, tabs, background });
    const navigate = url && !(opening.popup ? isBlank(url) : url === 'about:blank');
    if (opening.opener && navigate) page.main.opening = true;
    tabs.add(page);
    this.#pages.set(page.id, page);
    this.emit('Target.targetCreated', { targetInfo: page.info });
    for (const [parent, sub] of this.#autoAttach) {
      if (this.#matchesPageAutoAttach(sub.filter)) this.attach(page, sub.wait, parent, true, sub.flat !== false);
    }
    // A newly opened window replaces its initial empty document.
    if (navigate) page.main.navigate(url, {replace:!!opening.opener, ...opening.request}).catch(() => {});
    return page;
  }
  // A launched browser starts with a tab when its command line names one.
  openStartupPage() { this.#create(this.#default, 'about:blank'); }
  page(id) { return this.#pages.get(id); }
  frame(id) {
    for (const page of this.#pages.values()) { const frame = page.frame(id); if (frame) return frame; }
    return null;
  }
  openPopup(frame, { url, noopener, place, size, method, body, contentType, gesture, features, ...data }, sandboxFlags = null) {
    const {page} = frame;
    const opening = {tabs:page.tabs, windowName:data.name, opener:page.id, openerNumber:frame.number, openerFrameId:frame.id,
      openerReachable:!noopener, popupChain:gesture ? 0 : page.popupChain + 1, sandboxFlags, inherits:page.inheritance, request:{method, body, contentType, gesture, form:data.form, ...frame.askedBy(data)}};
    if (size) opening.metrics = opening.windowMetrics = {width:size[0], height:size[1], deviceScaleFactor:1, mobile:false};
    if (!noopener) {
      opening.clusterGroup = page.clusterGroup ?? page.id;
      opening.sessionStorage = new Map([...page.sessionStorage].map(([key,values]) => [key,new Map(values)]));
      if (place && !sandboxFlags && frame.engine &&
          (frame.origin !== 'null' || (!frame.cspSandboxed && frame.allows('popups-to-escape-sandbox')) ||
           (/^about:blank(?:#|$)/.test(url) && !frame.opaque && /^about:blank(?:#|$)/.test(frame.url))))
        opening.popup = {place, engine:frame.engine.owner ?? frame.engine, origin:frame.origin, site:frame.site, secure:frame.secure, url:isBlank(url) ? url : 'about:blank'};
      // Its first window is as big as the one that opened it, and so are the next.
      const {width, height} = page.metrics;
      if (opening.popup && !size && width) opening.metrics = {width, height};
    }
    return this.#create(page.context, url, opening);
  }
  closePage(page) {
    if (!this.#pages.delete(page.id)) return false;
    page.close();
    page.tabs.remove(page);
    page.context.services?.pageClosed(page);
    if (!page.tabs.pages.length) page.tabs.close();
    for (const id of [...page.sessions.keys()]) this.detach(id);
    this.emit('Target.targetDestroyed', { targetId: page.id });
    return true;
  }
  // Route between engines in the same context, origin and top-level site.
  // Use the same approximation of a registrable domain as the cookie jar.
  broadcast(sender, from, message) {
    const origin = sender.origin, originKey = sender.originKey ?? origin;
    const context = sender.page.context;
    const topSite = page => context.storageSite(page);
    const partition = topSite(sender.page);
    const matches = page => page.context === context && topSite(page) === partition;
    if (origin !== 'null') context.services?.broadcast(origin, from, message, matches);
    context.shared?.broadcast(originKey, from, message, matches);
    const sent = new Set();
    if (from) sent.add(from.owner ?? from);
    for (const p of this.#pages.values()) if (matches(p)) for (const f of p.main.tree()) {
      if (f.originKey === originKey && f.engine) {
        const owner = f.engine.owner ?? f.engine;
        if (!sent.has(owner)) { sent.add(owner); f.engine.message('broadcast', message); }
      }
      for (const w of f.workers.values()) for (const n of w.allWorkers()) {
        if (n.originKey === originKey && n.engine) {
          const owner = n.engine.owner ?? n.engine;
          if (!sent.has(owner)) { sent.add(owner); n.engine.message('broadcast', message); }
        }
      }
    }
  }
  // Keep the persistent copy here. Pages send one operation per mutation,
  // so concurrent changes to different keys cannot overwrite one another.
  changeStorage(context, tab, origin, {key = null, value = null}, source) {
    const local = !tab;
    const stores = local ? context.localStorage : tab.sessionStorage;
    const items = stores.get(origin) ?? new Map();
    const oldValue = items.get(key) ?? null;
    let suffix, fields;
    if (key === null) {
      if (!items.size) return;
      items.clear();
      suffix = 'domStorageItemsCleared';
      fields = {};
    } else {
      if (value === oldValue) return;
      if (value === null) {
        items.delete(key);
        suffix = 'domStorageItemRemoved';
        fields = {key};
      } else {
        items.set(key, value);
        suffix = oldValue === null ? 'domStorageItemAdded' : 'domStorageItemUpdated';
        fields = oldValue === null ? {key, newValue:value} : {key, oldValue, newValue:value};
      }
    }
    if (items.size) stores.set(origin, items);
    else stores.delete(origin);
    const storageId = {securityOrigin: origin, storageKey: origin + '/', isLocalStorage: local};
    const storage = {kind: local ? 'localStorage' : 'sessionStorage', key, oldValue, newValue:value, url:source?.url ?? ''};
    for (const page of this.#pages.values()) {
      if (page.context !== context || (tab && tab !== page)) continue;
      let seen = false;
      for (const frame of page.main.tree()) {
        if (frame.origin !== origin || frame.opaque || (origin === 'null' && source !== frame)) continue;
        seen = true;
        if (frame === source) continue;
        // A shared map needs one update, but every other document in
        // the group must receive its own event, including sibling frames.
        const apply = frame.storageOwner === frame && frame !== source?.storageOwner;
        if (apply || source) frame.engine?.fetched(-1, {storage: {...storage, apply}});
      }
      if (seen) page.emit('DOMStorage', 'DOMStorage.' + suffix, {storageId, ...fields});
    }
  }
  cookiesChanged(context) { for (const p of this.#pages.values()) if (p.context === context) p.cookiesChanged(); }
  #importStores({browserContextId,storageState}) {
    if (browserContextId !== undefined && typeof browserContextId !== 'string')
      throw Error('Expected browserContextId to be a string');
    const context = this.#context(browserContextId);
    const {cookies,localStorage} = fixtureStores(storageState);
    const previous = context.localStorage;
    context.cookies = cookies;
    context.localStorage = localStorage;
    this.cookiesChanged(context);
    // One replacement per shared Storage object, even for thousands
    // of keys. Preserve references returned to scripts before import.
    for (const page of this.#pages.values()) {
      if (page.context !== context) continue;
      const seen = new Set();
      for (const frame of page.main.tree()) {
        const {origin} = frame;
        if (frame.opaque || !frame.engine || frame.storageOwner !== frame ||
            (!previous.has(origin) && !localStorage.has(origin))) continue;
        const entries = [...(localStorage.get(origin) ?? [])];
        frame.engine.fetched(-1,{storage:{kind:'localStorage',apply:true,entries}});
        if (seen.has(origin)) continue;
        seen.add(origin);
        const storageId = {securityOrigin:origin,storageKey:origin+'/',isLocalStorage:true};
        if (previous.has(origin)) page.emit('DOMStorage','DOMStorage.domStorageItemsCleared',{storageId});
        for (const [key,newValue] of entries)
          page.emit('DOMStorage','DOMStorage.domStorageItemAdded',{storageId,key,newValue});
      }
    }
    return {};
  }
  setCookies(context, cookies) {
    for (const c of cookies) if (!context.cookies.setParam(c)) throw Object.assign(new Error('Invalid cookie fields'), { code: -32602 });
    this.cookiesChanged(context);
    return {};
  }
  // Without bytes, the file could not be had.
  async download({ id: frameId, page }, url, name, bytes) {
    const guid = newId().toLowerCase();
    const to = page.context.downloads ?? this.#default.downloads;
    this.send({ method: 'Browser.downloadWillBegin', params: { frameId, guid, url, suggestedFilename: name } });
    let state = 'canceled', filePath;
    if (bytes && to?.downloadPath && to.behavior !== 'deny') {
      try {
        await mkdir(to.downloadPath, { recursive: true });
        // a name from the network must stay inside the directory
        const file = to.behavior === 'allowAndName' ? guid : name.replace(/[/\\\0]/g, '_').replace(/^\.+/, '_');
        // The page chooses the name, so a file that is there stays as it is.
        const dot = file.lastIndexOf('.'), end = dot > 0 ? dot : file.length;
        for (let n = 0; ; n++) {
          const free = n ? `${file.slice(0, end)} (${n})${file.slice(end)}` : file;
          try { await writeFile(join(to.downloadPath, free), bytes, { flag: 'wx' }); filePath = `${to.downloadPath}/${free}`; break; }
          catch (e) { if (e.code !== 'EEXIST' || n === 100) throw e; }
        }
        state = 'completed';
      } catch {}
    }
    this.send({ method: 'Browser.downloadProgress', params: { guid, totalBytes: bytes?.length ?? 0, receivedBytes: bytes?.length ?? 0, state, filePath } });
  }

  // ------------------------------------------------------------ messages
  receive(text) {
    let m;
    if (typeof text === 'string') {
      try { m = JSON.parse(text); } catch { this.send({ error: { code: -32700, message: 'Message must be a valid JSON' } }); return; }
    } else m = text;
    if (m === null) { this.send({error:{code:-32600, message:'Invalid request'}}); return; }
    const { id, method, params = {}, sessionId } = m;
    const response = {id};
    let page = null;
    if (sessionId) {
      response.sessionId = sessionId;
      page = this.#sessions.get(sessionId);
      // A browser session has a null target. Only a missing session is invalid.
      if (page === undefined) {
        response.error = { code: -32001, message: 'Session with given id not found.' };
        this.send(response);
        return;
      }
    }
    try {
      // These domains belong entirely to the target and never reply early.
      if (page && typeof method === 'string' &&
          (method.startsWith('Runtime.') || method.startsWith('Input.') || method.startsWith('DOM.')))
        return this.#respond(response, page.handle(method, params, sessionId));
      return this.#receiveOther(response, method, params, page, sessionId);
    } catch (e) { this.#error(response, e); }
  }
  #reply(response) {
    // A worker can disappear while the engine is answering. Its route
    // has gone too, so never send a late response as a flattened packet.
    if (!response.sessionId || this.#sessions.has(response.sessionId)) this.send(response);
  }
  #respond(response, pending) {
    if (pending && typeof pending.then === 'function') {
      pending.then(
        result => { response.result = result; this.#reply(response); },
        e => { this.#error(response, e); }
      );
      return;
    }
    response.result = pending;
    this.send(response);
  }
  #error(response, e) {
    let code = -32000;
    if (e.code && Number.isInteger(e.code)) code = e.code;
    response.error = {code, message:e.message};
    this.#reply(response);
  }
  // Navigation and tool calls can reply before the command finishes.
  #receiveOther(response, method, params, page, sessionId) {
    let replied = false;
    const reply = result => {
      if (replied) return;
      replied = true;
      response.result = result;
      if (method === 'Target.detachFromTarget') this.send(response);
      else this.#reply(response);
    };
    try {
      const pending = this.#handle(method, params, page, sessionId) ?? page?.handle(method, params, sessionId, reply);
      if (pending == null) throw Object.assign(new Error(`'${method}' wasn't found`), { code: -32601 });
      if (typeof pending.then === 'function') {
        pending.then(reply, e => { if (!replied) this.#error(response, e); });
      } else {
        reply(pending);
      }
    } catch (e) {
      if (!replied) this.#error(response, e);
    }
  }
  // Same-origin frames and some popups share one engine. Query it once
  // per request and count it only once in the browser total.
  async #memory(method, p) {
    const named = typeof p.targetId === 'string';
    const pages = named ? [this.#pages.get(p.targetId)] : [...this.#pages.values()];
    if (named && !pages[0]) return {error:'target not found'};
    const reports = new Map(), byTarget = {};
    for (const q of pages) {
      const frames = method === 'Kitesurf.boaForceCollect' ? [q.main] : [...q.main.tree()];
      const owners = new Set();
      for (const f of frames) {
        const owner = f.engine?.owner;
        if (!owner || owners.has(owner)) continue;
        owners.add(owner);
        if (!reports.has(owner)) reports.set(owner, f.call(method, {resetPeak:p.resetPeak === true})
          .catch(e => ({error:e.message})));
      }
      const [own,...children] = await Promise.all([...owners].map(o => reports.get(o)));
      const value = own || {error:'no page engine'};
      byTarget[q.id] = children.length ? {...value,frames:children} : value;
    }
    if (named) return byTarget[p.targetId];
    if (method === 'Kitesurf.boaForceCollect') return {byTarget};
    let bytes = 0, deltaBytes = 0;
    for (const report of reports.values()) {
      const r = await report;
      if (!r.error) { bytes += r.totalSize; deltaBytes += r.totalSize - r.initialSize; }
    }
    return {byTarget, total:{bytes, deltaBytes, pageScriptBytes:bytes}};
  }
  // Single-page extensions default to the first target even when sent
  // over another page's CDP session. Diagnostics instead fan out.
  async #layout(method, p) {
    const named = typeof p.targetId === 'string';
    const page = named ? this.#pages.get(p.targetId) : null;
    if (method === 'Kitesurf.getLayoutMode') {
      if (named && !page) return {mode:this.layoutMode, error:'target not found'};
      return {mode:page ? page.layoutMode : this.layoutMode};
    }
    const off = typeof p.mode === 'string' && ['off', '0', 'false'].includes(p.mode.toLowerCase());
    const mode = off ? 'off' : 'full';
    const result = named ? {mode, scope:'target', targetId:p.targetId} : {mode, scope:'browser', targets:[...this.#pages.keys()]};
    if (named && !page) return {...result, error:'target not found'};
    if (!named) this.layoutMode = mode;
    const pending = [];
    for (const q of named ? [page] : this.#pages.values()) {
      q.layoutMode = mode;
      for (const f of q.main.tree()) if (f.engine) pending.push(f.call(method, {off}));
    }
    await Promise.all(pending);
    return result;
  }

  async #pageCommand(method, p) {
    const control = method === 'Kitesurf.setControlValue';
    const damage = method === 'Kitesurf.getPaintDamageSince';
    const failure = error => control ? {changed:false, error} : damage ? {nodeIds:[], overflow:false, error} : {error};
    if (damage && p.excludeNodeId !== undefined && (!Number.isInteger(p.excludeNodeId) || p.excludeNodeId <= 0))
      return failure('bad nodeId');
    if (control && (!Number.isInteger(p.nodeId) || p.nodeId <= 0)) return failure('bad nodeId');
    const page = typeof p.targetId === 'string' ? this.#pages.get(p.targetId) : this.#pages.values().next().value;
    if (!page) return failure('target not found');
    try {
      if (damage || method === 'Kitesurf.markPaintDamage') return await page.paintDamage(method, damage ? p.excludeNodeId : undefined);
      if (control) return await page.setControlValue(p.nodeId, p.value);
      return await page.main.hook('pageState');
    } catch (e) { return failure(e.message); }
  }
  async #diagnostics(method, p) {
    const navigation = method === 'Kitesurf.getNavigatePhases';
    const ask = async f => {
      if (navigation) return f.navigationPhases ?? null;
      try {
        if (method === 'Kitesurf.getFontFaces') return {json:JSON.stringify(await f.hook('fontFamilies'))};
        if (method === 'Kitesurf.getSceneStats') {
          const {stats, ...metrics} = await f.call(method, {});
          return {...metrics, statsJson:JSON.stringify(stats)};
        }
        // Per-document baselines. Do not reset a shared engine's peak
        // counter or affect a second tab's sampling interval.
        const sample = await f.call('Kitesurf.getMemoryStats', {});
        if (method === 'Kitesurf.resetMemprof') {
          f.memoryBaseline = sample;
          return {ok:true};
        }
        const baseline = f.memoryBaseline;
        return {json:JSON.stringify({source:'Goose', ...sample,
          deltaUsed:sample.usedSize - (baseline?.usedSize ?? sample.initialSize),
          deltaCollections:sample.collections - (baseline?.collections ?? 0)})};
      } catch (e) { return {error:e.message}; }
    };
    if (typeof p.targetId === 'string') {
      const page = this.#pages.get(p.targetId);
      if (!page) return navigation ? {phases:null,error:'target not found'} : {error:'target not found'};
      const reply = await ask(page.main);
      return navigation ? {phases:reply} : reply;
    }
    const byTarget = {};
    for (const q of this.#pages.values()) byTarget[q.id] = await ask(q.main);
    return {byTarget};
  }
  rendered(partial, size) {
    const r = this.renderer;
    if (!r.active) {
      if (r.framesRendered) r.relaunchCount++;
      r.initialRes = size;
      r.active = true;
    }
    r.framesRendered++;
    if (partial) r.partialFramesRendered++;
  }

  async #disposeRenderer() {
    const disposed = this.renderer.active;
    if (disposed) {
      const tasks = [];
      for (const q of this.#pages.values()) {
        for (const f of q.main.tree()) if (f.engine && f.base) tasks.push(f.call('Kitesurf.disposeRenderer', {}));
      }
      await Promise.all(tasks);
      this.renderer.active = false;
      this.renderer.initialRes = null;
    }
    return {disposed};
  }

  // A browser-level method; undefined when it is not one.
  #handle(method, p, page, sessionId) {
    switch (method) {
      case 'Network.clearBrowserCache': {
        const contexts = page ? [page.context] : [...this.#contexts.values()];
        for (const c of contexts) c.httpCache.clear();
        return Promise.all([...this.#pages.values()].filter(q => !page || q.context === page.context)
          .map(q => q.clearImageCache())).then(() => ({}));
      }
      case 'Kitesurf.setOutboundFilters':
        try {
          this.blockRequest = requestFilter(p);
          return {ok:true};
        } catch (e) { return {ok:false,error:e.message}; }
      case 'Kitesurf.setStorageState': return this.#importStores(p);
      // Like Chrome's, every window here has the focus. A client may have it
      // that one of a context's does.
      case 'Kitesurf.setWindowFocus':
        if (this.#pages.size) throw new Error('A page is open already');
        this.oneFocus = !!p.exclusive;
        return {};
      // In Chrome a client's code may use eval() only until its command returns
      // where a page's policies forbid it. This lets it do so later as well.
      case 'Kitesurf.setClientEvals':
        if (this.#pages.size) throw new Error('A page is open already');
        this.clientEvals = !!p.enabled;
        return {};
      case 'Kitesurf.getRendererInfo': return {...this.renderer};
      case 'Kitesurf.setPartialRaster':
        this.renderer.partialRaster = p.enabled !== false;
        return {enabled:this.renderer.partialRaster};
      case 'Kitesurf.disposeRenderer': return this.#disposeRenderer();
      case 'Kitesurf.setLayoutMode': case 'Kitesurf.getLayoutMode': return this.#layout(method, p);
      case 'Kitesurf.getSessionInfo':
        return {sessionId:this.#connectionId, entrypoint:'cdp', connectionMode:'browser',
          environment:'local', buildVersion:'@kitesurf-goose', colo:'local'};
      case 'Kitesurf.getPaintDamageSince': case 'Kitesurf.markPaintDamage':
      case 'Kitesurf.getPageState': case 'Kitesurf.setControlValue': return this.#pageCommand(method, p);
      case 'Kitesurf.getFontFaces': case 'Kitesurf.getSceneStats': case 'Kitesurf.getNavigatePhases':
      case 'Kitesurf.getMemprofDump': case 'Kitesurf.resetMemprof': return this.#diagnostics(method, p);
      case 'Kitesurf.getMemoryStats': case 'Kitesurf.boaForceCollect': return this.#memory(method,p);
      case 'Kitesurf.getConnectionInfo': return {connectionId:this.#connectionId};
      case 'Kitesurf.runJsShell': return runJsShell(this, this.#context(p.browserContextId ?? page?.context.id), p);
      case 'Kitesurf.getSceneHostManifest': case 'Kitesurf.readSceneHost': {
        if (!this.#sceneHost) this.#sceneHost = sceneAsset(this.assets);
        const {wasm,sha256} = this.#sceneHost;
        if (method === 'Kitesurf.getSceneHostManifest')
          return {abi:4,wireVersion:18,wasm:'scene_host.wasm',sha256,bytes:wasm.length,
            representations:['image'],retainedFrames:true,scrollDeltas:true,scrollRepairs:1,rectFill:true};
        const {offset,length} = p;
        if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(length) || length < 1 || length > 4194304)
          throw new Error('invalid scene-host read parameters');
        if (p.sha256 !== sha256) throw new Error('scene-host hash changed');
        if (offset >= wasm.length) throw new Error('scene-host offset is outside the artifact');
        return {sha256,offset,totalBytes:wasm.length,dataB64:wasm.toString('base64',offset,offset+length)};
      }
      case 'Kitesurf.recordScene': case 'Kitesurf.getRbiResources':
      case 'Kitesurf.startSceneStream': case 'Kitesurf.stopSceneStream':
      case 'Kitesurf.sceneFrameAck': case 'Kitesurf.getSceneResources': {
        const q = p.targetId !== undefined ? this.#pages.get(p.targetId) : page || this.#pages.values().next().value;
        if (q?.sceneCommand) return q.sceneCommand(method,p,sessionId);
        if (method === 'Kitesurf.recordScene' || method === 'Kitesurf.getRbiResources') return {error:'no page target'};
        throw new Error('no page target');
      }
      case 'Kitesurf.getScreencastStatus': {
        const q = p.targetId ? this.#pages.get(p.targetId) : page || this.#pages.values().next().value;
        return q ? {...q.castStatus(), pageTargets:this.#pages.size} : {error:'no page target'};
      }
      case 'Kitesurf.hasPendingCriticalResources': {
        if (p.targetId) {
          const q = this.#pages.get(p.targetId);
          return q ? {pending:q.network.critical} : {pending:false, error:'target not found'};
        }
        const byTarget = {};
        for (const q of this.#pages.values()) byTarget[q.id] = {pending:q.network.critical};
        return {byTarget};
      }
      case 'Browser.getVersion': return { protocolVersion: '1.3', product: 'Chrome/151.0.0.0', revision: '@kitesurf-goose', userAgent: USER_AGENT, jsVersion: '0' };
      case 'Browser.close': setImmediate(() => this.onclose?.()); return {};
      case 'Browser.getWindowForTarget': case 'Browser.getWindowBounds': {
        const window = method === 'Browser.getWindowForTarget'
          ? (p.targetId ? this.#page(p.targetId) : page)?.tabs
          : [...this.#contexts.values()].flatMap(c=>c.windows).find(w=>w.id===p.windowId);
        if (!window) throw new Error('Browser window not found');
        const bounds = {left:0, top:0, width:1280, height:720, windowState:window.minimized ? 'minimized' : 'normal'};
        return method === 'Browser.getWindowBounds' ? {bounds} : {windowId:window.id, bounds};
      }
      // There is no screen, so of a window's bounds only being minimized shows.
      case 'Browser.setWindowBounds': {
        const state = p.bounds?.windowState;
        if (state) [...this.#contexts.values()].flatMap(c=>c.windows).find(w=>w.id===p.windowId)?.minimize(state === 'minimized');
        return {};
      }
      case 'Browser.setContentsSize': return {};
      case 'Browser.grantPermissions': case 'Browser.resetPermissions': case 'Browser.setPermission': {
        const context = this.#context(p.browserContextId);
        if (method === 'Browser.grantPermissions') context.permissions.grant(p.origin, p.permissions);
        else if (method === 'Browser.setPermission') context.permissions.set(p.origin, p.permission, p.setting);
        else context.permissions.reset();
        return Promise.all([...this.#pages.values()].filter(q => q.context === context).map(q => q.emulation.tell())).then(() => ({}));
      }
      // Each page goes by what this was when its document began to load.
      case 'Browser.setGlobalPrivacyControl':
        if (typeof p.gpc !== 'boolean') throw Object.assign(new Error('Invalid parameters'), { code: -32602 });
        this.gpc = p.gpc;
        return { gpc: this.gpc };
      case 'Browser.getGlobalPrivacyControl': return { gpc: this.gpc };
      case 'Browser.setDownloadBehavior': this.#context(p.browserContextId).downloads = p; return {};
      case 'Browser.cancelDownload': return {};
      case 'Target.setDiscoverTargets': {
        if (p.filter !== undefined && !Array.isArray(p.filter)) throw Object.assign(new Error('Invalid filter'), { code: -32602 });
        const owner = sessionId ?? null;
        if (p.discover) {
          const sub = {filter:p.filter ?? null, announced:this.#discover.get(owner)?.announced ?? new Set()};
          this.#discover.set(owner, sub);
          this.hasDiscover = true;
          const sendTarget = targetInfo => this.#notifyDiscovery(owner, sub, 'Target.targetCreated', {targetInfo});
          for (const q of this.#pages.values()) {
            sendTarget(q.info);
            if (q.main.titleDirty && !q.main.engine?.isLazy && !q.main.opening) q.main.refreshTitle();
          }
          for (const w of this.#workers.values()) sendTarget(w.info);
          for (const info of this.#remoteTargets.values()) sendTarget(info);
          if (this.#remoteLocations.length) {
            const seq = ++this.#remoteSeq;
            return this.#syncRemoteTargets(seq).then(() => ({}));
          }
        } else {
          if (p.filter?.length) throw Object.assign(new Error('Unexpected filter when discovery is off'), {code:-32602});
          this.#discover.delete(owner);
          this.hasDiscover = this.#discover.size > 0;
          if (!this.#discover.size) this.#stopRemotePoll();
        }
        return {};
      }
      case 'Target.setAutoAttach': {
        if (p.filter !== undefined && !Array.isArray(p.filter)) throw Object.assign(new Error('Invalid filter'), { code: -32602 });
        const owner = sessionId ?? null;
        const subscriptions = page ? page.autoAttach : this.#autoAttach;
        if (!subscriptions) return {}; // workers have no child targets
        if (!p.autoAttach) {
          subscriptions.delete(owner);
          this.#detachAutomatic(owner);
          return {};
        }
        const sub = { wait: !!p.waitForDebuggerOnStart, filter: p.filter ?? null, flat: p.flatten !== false };
        subscriptions.set(owner, sub);
        const attachExisting = (target, matches) => {
          if (!matches || this.#alreadyAutoAttached(target, owner)) return;
          // Existing started targets do not pause again; targets still waiting on startup join the pause.
          this.attach(target, sub.wait && !!target.isWaitingForStart, owner, true, sub.flat !== false);
        };
        if (page?.main) {
          for (const frame of page.main.tree()) for (const worker of frame.workers.values())
            attachExisting(worker, matchesTargetFilter(sub.filter, worker.info.type));
        } else if (page?.workers) {
          for (const worker of page.workers.values())
            attachExisting(worker, matchesTargetFilter(sub.filter, worker.info.type));
        } else {
          if (this.#matchesPageAutoAttach(sub.filter)) {
            for (const q of this.#pages.values()) attachExisting(q, true);
          }
          for (const w of [...this.#workers.values(), ...this.#commonWorkers]) attachExisting(w, this.#names(sub.filter, w.info.type));
        }
        return {};
      }
      case 'Target.getTargets': {
        if (p.filter !== undefined && !Array.isArray(p.filter)) throw Object.assign(new Error('Invalid filter'), { code: -32602 });
        const filter = p.filter ?? this.#discover.get(sessionId ?? null)?.filter;
        let dirty = null;
        for (const q of this.#pages.values()) {
          if (q.main.titleDirty && !q.main.engine?.isLazy && !q.main.opening) (dirty ??= []).push(q.main.refreshTitle());
        }
        const build = () => {
          const all = [
            ...[...this.#pages.values()].map(q => q.info),
            ...[...this.#workers.values()].map(w => w.info),
            ...this.#remoteTargets.values(),
          ];
          return { targetInfos: all.filter(info => matchesTargetFilter(filter, info.type)) };
        };
        return dirty ? Promise.all(dirty).then(build) : build();
      }
      case 'Target.getTargetInfo': {
        if (p.targetId) {
          const remote = this.#remoteTargets.get(p.targetId);
          if (remote) return { targetInfo: remote };
          const target = this.#target(p.targetId);
          if (target.main?.titleDirty && !target.main.engine?.isLazy && !target.main.opening)
            return target.main.refreshTitle().then(() => ({ targetInfo: target.info }));
          return { targetInfo: target.info };
        }
        if (page?.main?.titleDirty && !page.main.engine?.isLazy && !page.main.opening)
          return page.main.refreshTitle().then(() => ({ targetInfo: page.info }));
        return { targetInfo: page?.info ?? { targetId: 'browser', type: 'browser', title: '', url: '', attached: true, canAccessOpener: false } };
      }
      case 'Target.createBrowserContext': { const c = new Context(newId()); this.#contexts.set(c.id, c); return { browserContextId: c.id }; }
      case 'Target.getBrowserContexts': return { browserContextIds: [...this.#contexts.keys()].filter(k => k !== this.#default.id), defaultBrowserContextId: this.#default.id };
      case 'Target.disposeBrowserContext': {
        const c = this.#context(p.browserContextId);
        for (const q of [...this.#pages.values()]) if (q.context === c) this.closePage(q);
        c.shared?.close();
        c.services?.close();
        c.httpCache.clear();
        this.#contexts.delete(c.id);
        return {};
      }
      case 'Target.createTarget': return { targetId: this.#create(this.#context(p.browserContextId), p.url, {
        background:p.background, newWindow:!!p.newWindow
      }).id };
      case 'Target.closeTarget': {
        const page = this.#page(p.targetId), close = () => ({ success: this.closePage(page) });
        return page.main.hearsLeave() ? page.main.tellLeave().then(close) : close();
      }
      case 'Target.attachToTarget': return { sessionId: this.attach(this.#target(p.targetId), false, sessionId ?? null, false, p.flatten !== false) };
      case 'Target.sendMessageToTarget': {
        const sid = p.sessionId;
        if (typeof sid !== 'string' || this.#wrapped.get(sid) !== (sessionId ?? null))
          throw Object.assign(new Error('No session with given id'), { code: -32602 });
        let inner;
        try { inner = JSON.parse(p.message); } catch {
          throw Object.assign(new Error('Message must be a valid JSON'), { code: -32602 });
        }
        if (!Number.isInteger(inner?.id) || typeof inner.method !== 'string')
          throw Object.assign(new Error('Invalid target message'), { code: -32602 });
        this.receive({ ...inner, sessionId: sid });
        return {};
      }
      case 'Target.attachToBrowserTarget': { const s = newId(); this.#sessions.set(s, null); return { sessionId: s }; }
      case 'Target.detachFromTarget': this.detach(p.sessionId ?? sessionId); return {};
      case 'Target.activateTarget': {
        const tab = this.#page(p.targetId);
        return tab.tabs.activate(tab);
      }
      case 'Target.setRemoteLocations': return this.#setRemoteLocations(p.locations);
      case 'Storage.getCookies': return { cookies: this.#context(p.browserContextId ?? page?.context.id).cookies.list() };
      case 'Storage.setCookies': return this.setCookies(this.#context(p.browserContextId ?? page?.context.id), p.cookies);
      case 'Storage.clearCookies': { const c = this.#context(p.browserContextId ?? page?.context.id); c.cookies.clear(); this.cookiesChanged(c); return {}; }
      case 'Storage.clearDataForOrigin':
      case 'Storage.clearDataForStorageKey': {
        const raw = method === 'Storage.clearDataForOrigin' ? p.origin : p.storageKey;
        const origin = raw === '*' ? '*' : raw.replace(/\/$/, '');
        const context = this.#context(page?.context.id);
        const types = p.storageTypes.split(',').map(t=>t.trim());
        if (types.includes('all') || types.includes('cookies')) { context.cookies.clearOrigin(origin); this.cookiesChanged(context); }
        if (types.includes('all') || types.includes('local_storage')) {
          if (origin === '*') for (const o of [...context.localStorage.keys()]) this.changeStorage(context, null, o, {});
          else this.changeStorage(context,null,origin,{});
        }
        if (types.includes('all') || types.includes('indexeddb')) context.indexedDB.clear(origin);
        if (types.includes('all') || types.includes('service_workers')) context.services?.clear(origin);
        if (types.includes('all') || types.includes('cache_storage')) context.cacheStorage.clear(origin);
        if (types.includes('all') || types.includes('file_systems')) context.opfs.clear(origin);
        if (types.includes('all')) {
          if (origin === '*') { context.httpCache.clear(); context.logins.clear(); }
          else { context.httpCache.clearOrigin(origin); context.logins.clearOrigin(origin); }
        }
        return {};
      }
      case 'Security.setIgnoreCertificateErrors': return {};
      case 'SystemInfo.getInfo': return { gpu: { devices: [], featureStatus: {}, driverBugWorkarounds: [], videoDecoding: [], videoEncoding: [] }, modelName: '', modelVersion: '', commandLine: '' };
    }
  }
}
