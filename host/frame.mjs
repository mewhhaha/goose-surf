// A frame of a page: one engine process, the document in it, and what that
// document asks of the host. Frames inside it are engines of their own.
import { Engine, Seat, sendAnswer } from './engine.mjs';
import { site } from './cookies.mjs';
import { displayable, isMedia, refererFor, referrerPolicyOf } from './network.mjs';
import { SharedMemory } from './shared-memory.mjs';
import { Worker, SharedWorkers, workerWish } from './worker.mjs';
import { ServiceWorkers } from './service-worker.mjs';
import { answer, decodeAs, documentEncoding, streamDecoder } from './encoding.mjs';
import { ancestorsRefuse, frameOptionsRefuse, ancestorReport, policyCovers, requiredPolicy, letsBeHeld, embedderPolicyOf, hasUpgradeInsecureRequests } from './policy.mjs';
import { Sockets } from './socket.mjs';
import { basename } from 'node:path';
import { bytesOf, isBlank, newId, now, safeDecode, trustworthy } from './common.mjs';

const CONTEXT_STEP = 1000;
const EARLY = 256, HANDLES = 2 ** 24; // see context_id in ks_page.goose
const isXML = mime => /^(text|application)\/xml$|\+xml$/.test(mime);
// What a sandbox allows, as its `allow-…` words; null is no sandbox.
// Normalize the unrestricted permission before intersecting policies.
const sandboxWords = text => {
  const words = text.toLowerCase().split(/[ \t\n\f\r]+/).filter(w => w.startsWith('allow-'));
  if (words.includes('allow-top-navigation')) words.push('allow-top-navigation-by-user-activation');
  return words;
};
const bothAllow = (a, b) => (!a ? b : !b ? a : a.filter(w => b.includes(w)));
const escapeHTML = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

function _dispatchFrameEvent(m) {
  const f = this._frame;
  if (f !== null && this === f.engine) {
    if (m.post === 'fetch') {
      if (!f._closed) {
        const net = f._net;
        if (net !== null && net.tryFastFetch(f, m.data, f._streams, f.engine, f.base, f._navigation)) return;
        f._fetchSlow(m.data);
      }
      return;
    }
    f._event(m);
  }
}

export class Frame {
  id = newId();
  loaderId = newId();
  url = 'about:blank';
  mime = 'text/html';
  title = '';
  titleDirty = false;
  referrerPolicy = '';
  charset = 'UTF-8'; // of the document
  navigationSource = null; // the document that started the navigation under way
  children = new Map(); // iframe element's key -> frame
  workers = new Map(); // the document's worker number -> worker
  base = 0; // id of the main world's context
  flags = null; // the sandbox its element or opener puts documents in
  sandbox = null; // the one its document is in
  history = []; // Session entries of this frame, including same-document entries.
  at = -1;
  engine = null;
  _imageResponse;
  // The frames that the entry gone back to had, until this document loaded,
  // and how many frames it made meanwhile.
  #oldFrames = null;
  #framesMade = 0;
  #making = true;
  order = -1;
  #restored = false;
  _doc = 0; // numbers documents, to tell same-document history entries
  _lifecycle = [];
  _loaded = false;
  _networkIdle = false;
  _navigation = 0;
  #pendingNavigation = null;
  #coming = 0; // the navigation that has neither a document yet nor failed
  #stops = 0;
  #asked = 0; // how often a client's navigation asked the document whether it may leave
  rewritten = false; // document.open() took the place of the empty document it starts with
  _idleTimer = null;
  _idleDue = 0;
  _idleCb = null;
  #windows = new Map(); // window number -> page the document opened
  #sockets = null;
  #deferred = new Map();
  _streams = new Map(); // fetch number -> controller of a response still arriving
  #sightChildren = new Set();
  #sightOn = false;
  _closed = false;
  _detached = false;
  _activeFetches = 0;
  _net = null;
  // Pre-declared own fields keep Frame 100% contiguous in es.props for O(1) JIT ICs.
  page = null;
  parent = null;
  key = 0;
  name = '';
  size = null;
  place = 0;
  number = 0;
  serviceWorker = undefined;
  controller = undefined;
  crossOriginIsolated = false;
  embedderPolicy = ''; // what it asks of the frames in it, or nothing
  sharedMemory = null;
  closedSharedWorkers = null;
  allowAttr = undefined;
  allowFullscreenAttr = undefined;
  ancestors = undefined;
  blockHiddenPlayback = undefined;
  container = undefined;
  cspAttr = undefined;
  cspSandboxed = undefined;
  domain = undefined;
  elementPolicy = undefined;
  formPolicy = undefined;
  framePolicy = undefined;
  fullscreenAllowed = undefined;
  historyHead = undefined;
  lastFramePng = undefined;
  memoryBaseline = undefined;
  navigationPhases = undefined;
  object = undefined;
  objectPolicy = undefined;
  ownSandbox = undefined;
  plainSize = undefined;
  policies = undefined;
  required = undefined;
  upgradeInsecureRequests = false;
  upgradeNavigations = null;
  sight = undefined;
  sized = undefined;
  srcAttr = undefined;
  toolsAllowed = undefined;
  watchSwap = undefined;
  watchLeave = false;
  watchStay = false;
  windowName = undefined;
  _fastReqCache = null;
  _fastReqSite = '';
  _fastReqRp = '';
  _fastReqUa = '';
  _fastReqLanguage = '';
  _fastReqGpc = false;
  _fastReqOrig = '';
  _fastReqRef = null;
  _fastLastProf = undefined;
  _fastLastKind = '';
  _fastLastMode = '';
  _fastLastDest = '';
  _fastLoaderVal = '';
  _fastLoaderJson = '';
  _fastDocUrlVal = '';
  _fastDocUrlJson = '';

  // `place`: where documents of the parent's origin go in its engine
  constructor(page, { parent = null, key = 0, name = '', size = null, place = 0 } = {}) {
    this.page = page;
    this._net = page.network;
    this.parent = parent;
    this.key = key;
    this.name = name;
    this.size = size;
    this.place = place;
    if (!parent && page.sandboxFlags) this.flags = this.sandbox = page.sandboxFlags;
    this.number = page.adopt(this);
    this.#sockets = new Sockets();
  }
  get main() { return !this.parent; }
  get closed() { return this._closed; }
  get navSeq() { return this._navigation; }
  // The document whose origin this one has.
  get site() {
    const u = this.url;
    return u.charCodeAt(0) === 97 && u.startsWith('about:') ? (this.parent?.site ?? this.page.popup?.site ?? u) : u;
  }
  allows(what) { return !this.sandbox || this.sandbox.includes('allow-' + what); }
  // https://html.spec.whatwg.org/#secure-context
  // Every document around this one counts too, and an empty one is as secure as its maker.
  get secure() {
    if (/^about:/.test(this.url)) return (this.parent ?? this.page.popup)?.secure ?? true;
    return trustworthy(this.url) && (!this.parent || this.parent.secure);
  }
  // Is its document of an origin of its own?
  get opaque() { return !!(this.sandbox && !this.sandbox.includes('allow-same-origin')); }
  _originSite = '';
  _originUrl = '';
  _originVal = 'null';
  get origin() {
    if (this.sandbox && !this.sandbox.includes('allow-same-origin')) return 'null';
    const u = this.url;
    if (u === this._originUrl) return this._originVal;
    const isAbout = u.charCodeAt(0) === 97 && u.startsWith('about:');
    if (isAbout) {
      if (this.parent && this.parent.origin === 'null') return 'null';
      if (this.main && this.page.popup?.origin === 'null') return 'null';
    }
    const s = isAbout ? (this.parent?.site ?? this.page.popup?.site ?? u) : u;
    if (s === this._originSite) return this._originVal;
    let o = 'null';
    try { o = new URL(s).origin; } catch {}
    this._originSite = s;
    this._originVal = o;
    this._originUrl = isAbout ? '' : u;
    return o;
  }
  get docId() { return this._doc; }
  get originKey() {
    const o = this.origin;
    if (o !== 'null') return o;
    if (this.opaque) return 'opaque:' + this.id;
    return this.parent && this.engine instanceof Seat ? this.parent.originKey : 'opaque:' + this.id;
  }
  #evalToolsAllowed(policyHeaders = []) {
    for (const raw of policyHeaders) {
      for (const item of raw.split(',')) {
        const m = /^\s*tools\s*=\s*(.*)$/i.exec(item);
        if (!m) continue;
        const rhs = m[1].trim();
        if (rhs === '()') return false;
        if (rhs === '*') continue;
        const inner = rhs.replace(/^\(|\)$/g, '').trim();
        if (!inner) return false;
        const parts = inner.split(/\s+/);
        const ok = parts.some(p => p === '*' || p === 'self' || p.replace(/^"|"$/g, '') === this.origin);
        if (!ok) return false;
      }
    }
    if (this.main) return true;
    if (!this.parent.toolsAllowed) return false;
    const allow = this.allowAttr;
    if (allow !== null && allow !== undefined) {
      for (const dir of String(allow).split(';')) {
        const words = dir.trim().split(/\s+/).filter(Boolean);
        if (!words.length || words[0].toLowerCase() !== 'tools') continue;
        const tokens = words.slice(1);
        const srcMatches = () => {
          if (!this.srcAttr || /^about:/i.test(this.srcAttr)) return /^about:/i.test(this.url);
          if (this.srcAttr === this.url) return true;
          try { return new URL(this.srcAttr, this.parent.site).origin === this.origin && this.origin !== 'null'; } catch { return false; }
        };
        if (!tokens.length) return srcMatches() || /^about:/i.test(this.url);
        if (tokens.includes('*')) return true;
        for (const tok of tokens) {
          const low = tok.toLowerCase();
          if (low === "'none'") return false;
          if (low === "'self'" && this.originKey === this.parent.originKey) return true;
          if (low === "'src'" && srcMatches()) return true;
          try { if (this.origin !== 'null' && new URL(tok).origin === this.origin) return true; } catch {}
        }
        return false;
      }
    }
    return this.originKey === this.parent.originKey;
  }
  #fullscreenHeaders = [];
  #permitsFullscreen(target) {
    for (const raw of this.#fullscreenHeaders) {
      for (const item of raw.split(',')) {
        const match = /^\s*fullscreen\s*=\s*(.*?)\s*$/i.exec(item);
        if (!match || match[1] === '*') continue;
        const tokens = match[1].replace(/^\(|\)$/g, '').trim().split(/\s+/);
        if (tokens.includes('*')) continue;
        if (tokens.includes('self') && target.originKey === this.originKey) continue;
        if (target.origin !== 'null' && tokens.includes('"' + target.origin + '"')) continue;
        return false;
      }
    }
    return true;
  }
  #evalFullscreenAllowed() {
    if (!this.#permitsFullscreen(this)) return false;
    if (this.main) return true;
    if (!this.parent.fullscreenAllowed || !this.parent.#permitsFullscreen(this)) return false;
    const allow = this.allowAttr;
    if (allow !== null && allow !== undefined) {
      for (const dir of String(allow).split(';')) {
        const words = dir.trim().split(/\s+/).filter(Boolean);
        if (!words.length || words[0].toLowerCase() !== 'fullscreen') continue;
        const tokens = words.slice(1);
        const srcMatches = () => {
          if (!this.srcAttr || /^about:/i.test(this.srcAttr)) return /^about:/i.test(this.url);
          if (this.srcAttr === this.url) return true;
          try { return new URL(this.srcAttr, this.parent.site).origin === this.origin && this.origin !== 'null'; } catch { return false; }
        };
        if (!tokens.length) return srcMatches() || /^about:/i.test(this.url);
        if (tokens.includes('*')) return true;
        for (const tok of tokens) {
          const low = tok.toLowerCase();
          if (low === "'none'") return false;
          if (low === "'self'" && this.originKey === this.parent.originKey) return true;
          if (low === "'src'" && srcMatches()) return true;
          try { if (this.origin !== 'null' && new URL(tok).origin === this.origin) return true; } catch {}
        }
        return false;
      }
    }
    if (this.allowFullscreenAttr) return true;
    return this.originKey === this.parent.originKey;
  }
  #sharesOrigin() { return !!this.parent.engine && this.allows('same-origin') && (/^about:/.test(this.url) || (this.origin !== 'null' && this.origin === this.parent.origin)); }
  // Same-origin seats share their parent’s in-memory Storage maps.
  get storageOwner() {
    if (this.#localRoot) return this.parent.parent.storageOwner;
    return this.parent && this.engine instanceof Seat ? this.parent.storageOwner : this;
  }

  // A grandchild can share its grandparent's origin across an intervening
  // remote frame. Keep the Window in the matching engine, while navigation
  // and load events still belong to the actual parent.
  #outerPlace = 0;
  #reserveOuter;
  #localSeat = null; // of a popup in its opener's process, now or before
  #localRoot = false;
  #outerWindow(action) {
    return this.parent.parent.hook('outerWindow', { action, key:this.parent.key, number:this.number }).catch(() => 0);
  }
  *tree() { yield this; for (const c of this.children.values()) yield* c.tree(); }

  // Gets the engine for the document about to come.
  #start(lazy = false) {
    const { browser } = this.page;
    const popup = this.main && this.page.popup;
    // It stays there when the frame that opened it goes.
    const owner = popup && this.page.openerFrame, inOwner = !!popup &&
      (owner ? !!owner.engine && (owner.engine.owner ?? owner.engine) === popup.engine : this.page.openerGone && popup.engine.hasScripts);
    const localPopup = inOwner && this.origin === popup.origin && !this.opaque &&
      (popup.origin !== 'null' || /^about:blank(?:#|$)/.test(this.url));
    const shared = localPopup || (!!this.place && this.#sharesOrigin());
    const localRoot = !!this.#outerPlace && !shared && this.origin !== 'null' &&
      this.origin === this.parent.parent.origin && !!this.parent.parent.engine;
    if (this.engine && !this.engine.hasPopups && this.#localRoot === localRoot &&
        (this.engine instanceof Seat) === (shared || localRoot)) return;
    if (this.#localRoot) this.#outerWindow('remote');
    this.#localRoot = localRoot;
    if (popup && !localPopup) {
      if (inOwner) this.page.tellOpener({type:'remote', url:this.url});
      this.page.popup = null;
    }
    this.engine?.kill();
    if (!shared && this.place) this.parent.engine?.fetched(-1, { frameRemote: this.key });
    const engine = this.engine = localPopup ? popup.engine.seat(popup.place,true) :
      localRoot ? this.parent.parent.engine.seat(this.#outerPlace) :
      shared ? this.parent.engine.seat(this.place) : new Engine(browser.program, browser.assets, { lazy: lazy && this.main });
    engine._frame = this;
    engine.onevent = _dispatchFrameEvent;
    if (localPopup) (this.#localSeat = engine).onlateclose = () => this._post('close');
    engine.onexit = () => {
      this.page.context.indexedDB.release(engine);
      this.page.context.slowCrypto?.release(engine);
      this.page.context.cacheStorage.release(engine);
      this.page.context.opfs.release(engine);
      if (this._closed || engine !== this.engine) return;
      for (const w of this.workers.values()) w.close();
      this.workers.clear();
      this.sharedMemory?.release(this);
      this.sharedMemory = null;
      this.closedSharedWorkers = null;
      this.engine = null;
      this.page.crashed(this);
    };
  }
  call(method, params) {
    if (!this.engine) return Promise.reject(new Error(this._closed || !this.base ? 'Cannot find context with specified id' : 'Target crashed'));
    return this.engine.call(method, params);
  }
  // Calls a function the prelude offers the host.
  // Waits for the images its styles ask for, if not for long.
  async imagesLoaded(print) {
    for (let i = 0; i < 200 && (await this.hook('images', i === 0 ? print : !!print).catch(() => 0)) > 0; i++) await new Promise(f => setTimeout(f, 5));
  }
  async hook(name, argument) { return JSON.parse((await this.call('Host.call', { name, argument })).json ?? 'null'); }
  console(type, text) {
    this.page.emit('Runtime', 'Runtime.consoleAPICalled', { type, args: [{ type: 'string', value: text }], executionContextId: this.base, timestamp: Date.now() });
  }
  // Ends the frame and everything in it.
  detach() {
    if (this._detached) return;
    this._detached = true;
    clearTimeout(this._idleTimer);
    this._idleTimer = null;
    this._idleDue = 0;
  }
  close(reason) {
    if (this._closed) return;
    this._closed = true;
    this._detached = true;
    if (this.#localSeat) this.#localSeat.onlateclose = null;
    if (this.#reserveOuter) this.#outerWindow('remove');
    // Both sides outlive individual documents. Only dropping the frame
    // severs the link to an auxiliary browsing context.
    if (this.main) this.page.tellOpener({ type: 'closed' });
    for (const popup of this.#windows.values()) {
      popup.main.windowEvent(this, { type: 'closed' });
      popup.openerReachable = false;
      popup.openerGone = true;
    }
    this.#windows.clear();
    this.#leave(reason);
    this.engine?.kill();
    this.page.abandon(this);
  }
  // The document goes away.
  #finishDeferred(id, activate) {
    const request = this.#deferred.get(id);
    if (!request) return;
    this.#deferred.delete(id);
    if (activate) this.page.network.loadForPage(this,
      { ...request, kind:'fetch', keepalive:true, stream:true },
      { control() {}, part() {} }).catch(() => {});
  }
  #leave(reason, except) {
    // Going back to this entry later shows its frames where they were.
    const entry = this.history[this.at];
    if (entry && this.children.size) entry.frames = [...this.children.values()].filter(c => c.order >= 0 && c.history.length > 0)
      .map(({order, name, history, at}) => ({order, name, history, at}));
    this.#framesMade = 0;
    this.#making = true;
    for (const id of this.#deferred.keys()) this.#finishDeferred(id, true);
    clearTimeout(this._idleTimer);
    this._idleTimer = null;
    this._idleDue = 0;
    this.page.revokeGc(this);
    this.page.context.services?.leave(this);
    this.page.context.shared?.leave(this);
    if (this.engine) {
      this.page.context.ports.release(this.engine);
      this.page.context.indexedDB.release(this.engine);
      this.page.context.slowCrypto?.release(this.engine);
      this.page.context.cacheStorage.release(this.engine);
      this.page.context.opfs.release(this.engine);
      this.page.context.releaseURLs(this.engine);
    }
    this.page.network.cancel(this, except);
    this._streams.clear();
    this._imageResponse = null;
    this.lastFramePng = null;
    this.#sockets.drop();
    this.#sightOn = false;
    this.#sightChildren.clear();
    this.parent?.setChildSight(this.key, false);
    for (const w of this.workers.values()) w.close();
    this.workers.clear();
    this.sharedMemory?.release(this);
    this.sharedMemory = null;
    this.closedSharedWorkers = null;
    for (const c of [...this.children.values()]) this.#remove(c, reason);
  }
  // Would this document or one in it hear that it goes away?
  hearsLeave() { return this.watchLeave || [...this.children.values()].some(c => c.hearsLeave()); }
  // Tells the documents here that another takes their place, while their
  // requests can still go out as theirs. One that is busy isn't waited for.
  async tellLeave(dropped = false, nested = false) {
    if (this._closed) return;
    this.#toldLeave = !dropped;
    const tasks = [...this.children.values()].map(c => c.tellLeave(dropped, true));
    if (this.engine && !this.engine.isLazy && (!nested || this.#localRoot || !(this.engine instanceof Seat))) {
      let timer;
      tasks.push(Promise.race([
        this.hook('tellLeave', dropped).catch(() => {}),
        new Promise(done => { timer = setTimeout(done, 1000); }),
      ]).finally(() => clearTimeout(timer)));
    }
    await Promise.all(tasks);
  }
  // From then until the next document is here, this one can't send the frame
  // elsewhere or keep what comes out. It may have asked before it heard. What
  // stays (`by`, such as a page around this one) still can.
  #toldLeave = false;
  #ignores(by = this) { return this.#toldLeave && by.#toldLeave; }
  // Would this document or one in it ask the user to stay?
  mayStay() { return this.watchStay || [...this.children.values()].some(c => c.mayStay()); }
  // Whether they let a client put another document here. One that is busy with
  // anything but that question has no say.
  async letsGo(nested = false) {
    if (this._closed || !this.mayStay()) return true;
    if (this.engine && !this.engine.isLazy && (!nested || this.#localRoot || !(this.engine instanceof Seat))) {
      const said = this.hook('mayLeave').catch(() => true), late = Symbol('late');
      for (;;) {
        let timer;
        const answer = await Promise.race([said, new Promise(done => { timer = setTimeout(done, 1000, late); })]);
        clearTimeout(timer);
        if (answer === false) return false;
        if (answer !== late || !this.page.asksToStay) break;
      }
    }
    for (const c of [...this.children.values()]) if (!await c.letsGo(true)) return false;
    return true;
  }
  async unloadTree(nested = false) {
    if (this._closed) return;
    const tasks = [];
    for (const c of [...this.children.values()]) tasks.push(c.unloadTree(true));
    if (this.engine && !this.engine.isLazy && (!nested || this.#localRoot || !(this.engine instanceof Seat))) {
      tasks.push(Promise.race([
        this.hook('leave', false).catch(() => {}),
        new Promise(r => setTimeout(r, 200)),
      ]));
    }
    if (tasks.length) await Promise.all(tasks);
  }
  // The frame that goes is told of before those in it.
  #detachSubtree(child) {
    this.page.emit('Page', 'Page.frameDetached', { frameId: child.id, reason: 'remove' });
    for (const d of [...child.children.values()]) this.#detachSubtree(d);
    child.detach();
    this.page.abandon(child);
    this.page.dropContexts(child);
  }
  #remove(child, reason) {
    this.children.delete(child.key);
    this.setChildSight(child.key, false);
    const told = reason !== 'page closed';
    if (told) this.page.emit('Page', 'Page.frameDetached', { frameId: child.id, reason: 'remove' });
    child.close(reason);
    if (told) this.page.dropContexts(child);
  }
  // The page crashed, and the documents in it are gone with it. As in Chromium
  // clients hear of the frames that had a process of their own, then of the
  // crash, and nothing more: they drop the other frames by themselves.
  crashed() {
    const tell = frame => {
      for (const c of frame.children.values()) {
        if (c.engine && !(c.engine instanceof Seat)) this.page.emit('Page', 'Page.frameDetached', { frameId: c.id, reason: 'remove' });
        else tell(c);
      }
    };
    tell(this);
    for (const c of [...this.children.values()]) this.#remove(c, 'page closed');
  }

  // ------------------------------------------------------------ events
  _event(m) {
    if (this._closed) return;
    if (m.post !== undefined) { this._post(m.post, m.data); return; }
    if (m.event) {
      if (this._detached && m.event.startsWith('Page.')) return;
      if (m.event === 'Page.fileChooserOpened') this.page.choosing(this, m.params);
      else {
        if (m.event.startsWith('Runtime.') && !this.#numbered(m)) return;
        if (m.event === 'Runtime.consoleAPICalled' && m.params?.stackTrace) this.page.fixStackTrace(this, m.params.stackTrace);
        if (m.event === 'Runtime.exceptionThrown' && m.params?.exceptionDetails?.stackTrace) this.page.fixStackTrace(this, m.params.exceptionDetails.stackTrace);
        this.page.emit(m.event.split('.')[0], m.event, m.params);
      }
    }
    else if (m.lifecycle) {
      // The initial blank frame can finish synchronously before its host
      // context is assigned. Later documents must match their own context.
      if (m.ctx === undefined || m.ctx === this.base || this._initialBlank) this._reached(m.lifecycle);
    }
    else if (m.sameDocument !== undefined) this.#sameDocument(m.sameDocument, m.how, m.delta, m.position);
    else if (m.dialog === 'debugger') this.page.paused(this, m);
    else if (m.dialog === 'sync') this._answer(JSON.parse(m.message));
    else if (m.dialog) this.page.openDialog(this, m);
  }
  // Code can run in the first document of a frame before this side knows of it.
  #unnumbered = null;
  #numbered(m) {
    const said = m.params?.exceptionDetails ?? m.params;
    if (!(said?.executionContextId < 0)) return true;
    if (!this.base) { (this.#unnumbered ??= []).push(m); return false; }
    said.executionContextId += EARLY + this.base;
    for (const it of [said.exception, ...said.args ?? []]) if (it?.objectId < HANDLES) it.objectId = String(+it.objectId + this.base * HANDLES);
    return true;
  }
  _navigationStart = 0;
  // The opener can use the initial empty document immediately. Exposing
  // its URL or load to an attaching CDP client would signal that the
  // requested document is ready, even before response headers arrive.
  opening = false;
  get targetURL() { return this.opening || this._uncommitted ? '' : this.url; }
  _initialBlank = false;
  _uncommitted = false;
  _reached(name) {
    if (this._closed || this._detached || this.opening) return;
    if (this.navigationPhases) {
      const elapsed = performance.now() - this._navigationStart;
      if (name === 'DOMContentLoaded') this.navigationPhases.domContentLoadedMs = elapsed;
      if (name === 'load') this.navigationPhases.loadMs = elapsed;
    }
    if (name === 'DOMContentLoaded' && this.main) this.page.emit('Page', 'Page.domContentEventFired', { timestamp: now() });
    if (name === 'load' && this.main) this.page.emit('Page', 'Page.loadEventFired', { timestamp: now() });
    this._mark(name);
    if (name === 'DOMContentLoaded' && !this.engine?.isLazy) this.refreshTitle();
    if (name === 'load') {
      this._imageResponse = null;
      if (!this._initialBlank) this.#making = false;
      // A frame that is on its way elsewhere goes on loading.
      if (!this.#coming || this.#coming !== this._navigation) this._stopped();
      // The first main document is the target's implicit about:blank. Its
      // delayed load can race a client attaching to the newly opened tab.
      if (!this._initialBlank && (!this.main || this._doc > 1)) this.page.accessibilityLoaded(this);
      // The parent dispatches the initial empty document's load synchronously.
      // A replacement may commit before this document ever fires load.
      if (!this._initialBlank && (this.object || this.#localRoot || !(this.engine instanceof Seat)))
        this.parent?.engine?.fetched(-1, { frameLoaded:this.key });
      this._initialBlank = false;
      this.networkChanged();
    }
  }
  _stopped() {
    this.#coming = 0;
    if (this._closed || this._detached) return;
    this.page.emit('Page', 'Page.frameStoppedLoading', { frameId: this.id });
  }
  _mark(name) {
    if (this._closed || this._detached) return;
    this._lifecycle.push(name);
    if (name === 'load') this._loaded = true;
    else if (name === 'networkIdle') this._networkIdle = true;
    const params = { frameId: this.id, loaderId: this.loaderId, name, timestamp: now() };
    for (const [id, domains] of this.page.sessions) if (domains.has('lifecycle')) this.page.browser.send({ method: 'Page.lifecycleEvent', params, sessionId: id });
  }
  replayLifecycle(sessionId) {
    if (this._closed || this._detached || this.opening) return;
    for (const name of this._lifecycle) this.page.browser.send({ method: 'Page.lifecycleEvent', params: { frameId: this.id, loaderId: this.loaderId, name, timestamp: now() }, sessionId });
  }
  // networkIdle follows half a second without requests after load, unless the
  // page crashed by then.
  networkChanged() {
    if (!this._loaded || this._networkIdle) return;
    if (this._closed || this._detached || !this.engine || this.opening || this.page.network.busy(this)) {
      this._idleDue = 0;
      return;
    }
    this._idleDue = Date.now() + 500;
    if (this._idleTimer === null) this._armIdleTimer(500);
  }
  _armIdleTimer(ms) {
    let cb = this._idleCb;
    if (cb === null) {
      cb = this._idleCb = () => {
        this._idleTimer = null;
        if (this._closed || this._detached || !this.engine || this.opening || this._idleDue === 0 || this.page.network.busy(this)) return;
        const rem = this._idleDue - Date.now();
        if (rem > 0) { this._armIdleTimer(rem); return; }
        this._mark('networkAlmostIdle');
        this._mark('networkIdle');
      };
    }
    this._idleTimer = setTimeout(cb, ms);
  }
  #titlePending = false;
  async refreshTitle() {
    if (!this.main || this.#titlePending) return;
    this.titleDirty = false;
    this.#titlePending = true;
    try {
      const { result } = await this.call('Runtime.evaluate', { expression: 'document.title', returnByValue: true });
      if (result.value === this.title) return;
      this.title = result.value;
      if (this.at >= 0) this.history[this.at].title = this.title;
      this.page.infoChanged();
    } catch {} finally {
      this.#titlePending = false;
    }
  }
  _post(type, data) {
    const { page } = this;
    switch (type) {
      case 'fetch': this._fetch(data); break;
      case 'cancel': this._streams.get(data.id)?.abort(); break;
      case 'localLoad': page.network.tellLocal(this, data).catch(() => {}); break;
      case 'ask': this._ask(data); break;
      case 'axNodes': page.accessibilityChanged(this,data); break;
      case 'ariaNotify': page.ariaNotified(this,data); break;
      case 'styleUpdate': page.styleUpdate(this,data); break;
      case 'domMuts': page.domMuts(this,data); break;
      case 'sheet': page.sheetEvent(this,data); break;
      case 'script': page.parsed(this, data); break;
      case 'modulePhase': page.emit('Debugger', 'Kitesurf.modulePhase', {...data, executionContextId:this.base}); break;
      case 'dynScript': page.dynScript(this, data); break;
      case 'scriptFailed': page.scriptFailed(this, data); break;
      case 'runtimeScript': page.runtimeScript(this, data); break;
      case 'violation': page.violation(data); break;
      case 'tools': page.toolsChanged(this,data); break;
      case 'toolResult': page.toolResult(this,data); break;
      case 'pageTools': page.pageToolsChanged(this, data); break;
      case 'pageGetTools': page.pageGetTools(this, data); break;
      case 'pageExecTool': page.pageExecTool(this, data); break;
      case 'pageToolDone': page.pageToolDone(this, data); break;
      case 'pageCancelTool': page.pageCancelTool(this, data); break;
      case 'deferFetch': this.#deferred.set(data.id, data); break;
      case 'finishDeferred': this.#finishDeferred(data.id, data.activate); break;
      case 'cancelDocument':
        if (data.loaderId === this.loaderId) page.network.cancelDocument(this, data.loaderId);
        break;
      case 'stop': if (!data.own || !this.#ignores(this.askedBy(data).initiator)) this.stop(data.loading, data.local); break;
      case 'navigate': this.#scripted(data.url, data); break;
      case 'policies': this.policies = data.list; this.framePolicy = data.frames; this.formPolicy = data.forms; this.objectPolicy = data.objects; this.#updateUpgradePolicy(this.policies); break;
      case 'watchSwap': this.watchSwap = true; break;
      case 'watchLeave': this.watchLeave = true; break;
      case 'watchStay': this.watchStay = true; break;
      case 'swapped': this.#swapped?.(data.text); break;
      case 'windowName': this.windowName = data.name; break;
      case 'referrerPolicy': this.referrerPolicy = data.policy; break;
      case 'replaceInitial': this.rewritten = true; if (this.history[this.at]) this.history[this.at].initial = false; break;
      case 'documentOpened': page.emit('Page', 'Page.documentOpened', { frame: { ...this.describe(), url: this.#ownAddress(data.url) ? data.url : this.url } }); break;
      case 'focus': page.focusFrame(this); break;
      case 'tabOn': page.tabOn(this, data); break;
      case 'blobURL': page.context.blobURL(this.engine,this.origin,data,this.originKey); break;
      case 'port': page.context.ports.post(data, this.engine); break;
      case 'workerMessage': this.workers.get(data.id)?.message(data); break;
      case 'broadcast': page.browser.broadcast(this, this.engine, data); break;
      default: this._postOther(type, data); break;
    }
  }
  _postOther(type, data) {
    const { page } = this;
    switch (type) {
      case 'reload': {
        if (this.#ignores(this.askedBy(data).initiator)) break;
        const stops = this.#stops;
        page.emit('Page', 'Page.frameRequestedNavigation', { frameId: this.id, reason: 'reload', url: this.url, disposition: 'currentTab' });
        this.#soon(() => { if (stops === this.#stops) this.reload(false, true); });
        break;
      }
      case 'documentDomain': {
        if (this.origin === 'null' || this.sandbox || this.page.originClusters?.get(this.origin)) break;
        const host = new URL(this.origin).hostname;
        if (host === data.domain || host.endsWith('.' + data.domain)) this.domain = data.domain;
        break;
      }
      case 'history': {
        const {tabHistory} = page;
        if (this.#ignores(this.askedBy(data).initiator)) break;
        if (!data.request) {
          tabHistory.ask(data.delta);
          this.#soon(() => { tabHistory.go(null,this); });
          break;
        }
        const entry = data.request && this.history[this.at + data.delta];
        this.#soon(() => {
          tabHistory.go(() => tabHistory.target(this,entry),this,data.request);
        });
        break;
      }
      case 'entryState': {
        const e = this.history[this.at + (data.delta || 0)];
        if (!e || e.origin !== this.origin) break;
        if (data.key && !e.key) e.key = data.key;
        if (data.id && !e.navId) e.navId = data.id;
        if (e.doc === this._doc) {
          if (data.navState !== undefined) e.navState = data.navState;
          if (data.state !== undefined) e.state = data.state;
          if (data.scroll !== undefined) e.scroll = data.scroll;
        }
        break;
      }
      case 'open': {
        if (!this.allows('popups')) break;
        // Clients that set a size on every page leave out windows that say theirs.
        page.emit('Page', 'Page.windowOpen', { url:data.url, windowName:data.name ?? '', userGesture:!!data.gesture,
          windowFeatures:(data.features ?? '').toLowerCase().split(/[\s,]+/).filter(Boolean) });
        const popup = page.browser.openPopup(this, data, this.allows('popups-to-escape-sandbox') ? null : this.sandbox);
        if (data.id) this.#windows.set(data.id, popup);
        break;
      }
      case 'window': this.#toWindow(data); break;
      case 'drawFrames': page.drawFrames(this).finally(() => this.hook('framesDrawn').catch(() => {})); break;
      case 'resizeWindow': if (this.main) page.resizeWindow(data.width, data.height); break;
      case 'close': if (this.main && (page.opener || page.tabHistory.steps.length === 1)) this.unloadTree().finally(() => page.browser.closePage(page)); break;
      case 'cookie': if (this.opaque) break; page.context.cookies.setHeader(this.site, data.cookie, true); page.cookiesChanged(this); break;
      case 'storage': if (this.opaque) break; page.browser.changeStorage(page.context, data.kind === 'sessionStorage' ? page : null, this.origin, data, this); break;
      case 'download': this.#download({ url: data.url, name: data.name }); break;
      case 'frame': this.#frame(data); break;
      case 'frameGone': {
        const c = this.children.get(data.key);
        if (c) {
          this.children.delete(data.key);
          this.setChildSight(c.key, false);
          if (c.engine && !(c.engine instanceof Seat)) {
            this.#detachSubtree(c);
            c.unloadTree().finally(() => c.close('page closed'));
          } else this.#remove(c, 'remove');
        }
        break;
      }
      case 'frameCSP': { const c = this.children.get(data.key); if (c) c.cspAttr = data.csp; break; }
      case 'frameStop': {
        const c = this.children.get(data.key);
        if (c) {
          if (data.rewritten) c.rewritten = true;
          c.stop(false, true);
        }
        break;
      }
      case 'frameSandbox': { const c = this.children.get(data.key); if (c) { c.ownSandbox = data.sandbox; c.flags = bothAllow(this.sandbox, data.sandbox); } break; }
      case 'frameAllow': {
        const c = this.children.get(data.key);
        if (c) c.#framePermissions(data.allow, data.allowfullscreen);
        break;
      }
      case 'frameIntrinsic':
        if (this.parent && !this.object) {
          // How big it was before, for a document that mayn't know the rest.
          if (data.size && !this.sized) this.plainSize = this.size;
          this.sized = !!data.size;
          if (!data.direct) this.parent.engine?.fetched(-1, {frameIntrinsic:this.key, size:data.size});
        }
        else if (this.object && this.mime === 'image/svg+xml') this.parent.engine?.fetched(-1, {frameIntrinsic:this.key, size:data.size});
        break;
      case 'frameSize': this.children.get(data.key)?.resize(data); break;
      case 'frameSight': this.children.get(data.key)?.updateSight(data); break;
      case 'watchSight': {
        this.#sightOn = !!data.on;
        this.parent?.setChildSight(this.key, this.#sightOn || this.#sightChildren.size > 0);
        break;
      }
      case 'scrollOn': this.parent?.hook('frameScroll', { key: this.key, ...data }).catch(() => {}); break;
      case 'socket': case 'socketSend': case 'socketClose': {
        const { engine, base } = this;
        this.#sockets.post(this, type, data, (id, r) => {
          if (!this._closed && base === this.base && engine === this.engine) engine.fetched(id, r);
        });
        break;
      }
      case 'serviceMessage': page.context.services?.message(this,data); break;
      case 'sharedWorker':
        (page.context.shared ??= new SharedWorkers()).connect(this,data);
        break;
      case 'worker': this.workers.set(data.id, new Worker(this, workerWish(data))); break;
      case 'workerGone': this.workers.get(data.id)?.close(); this.workers.delete(data.id); break;
    }
  }
  // Runs after the answer to the call that asked for it has been sent.
  #soon(f, by = this) {
    const { engine, base } = by;
    engine.owner.afterTurn(() => { if (!this._closed && !this._detached && base === by.base && engine === by.engine) f(); });
  }
  async _answer(o) {
    const { engine } = this;
    if (o.what === 'shared') {
      if (this.sharedMemory) return this.sharedMemory.answer(this, null, o);
      return o.op === 'bytes' ? engine?.answerDialog(false, '') : engine?.answerDialog(true, 'null');
    }
    if (o.what === 'siblingOwner') {
      // Only a live sibling may be queried. No attributes, documents or
      // storage cross processes, even after explicit domain relaxation.
      const child = o.id.startsWith('sibling:') && this.#windowAt(o.id);
      let result = 'denied';
      if (child && child.parent === this.parent && this.parent && !child.closed &&
          this.parent.children.get(child.key) === child && this.#sameDomain(child)) {
        result = null;
        if (child.#sameDomain(this.parent)) result = child.container;
      }
      engine?.answerDialog(true, JSON.stringify(result));
      return;
    }
    if (o.what === 'parentFrameIndex') {
      const parent = this.parent;
      let value = parent?.children.size || 0;
      if (o.index !== undefined) {
        const child = parent && Array.from(parent.children.values())[o.index];
        value = child === this ? 'self' : child ? this.#nameOf(child) : null;
      }
      engine?.answerDialog(true, JSON.stringify(value));
      return;
    }
    const r = o.what === 'opfs' ? this.page.context.opfs.askFor(engine, this.origin, this.page.context.storageSite(this.page), o)
      : await answer(this.page.network, this, o);
    if (engine === this.engine) engine?.answerDialog(true, JSON.stringify(r));
  }
  async _ask(data) {
    const { engine, base } = this;
    let r;
    if (data.what === 'cacheStorage') {
      const {context} = this.page;
      r = context.cacheStorage.ask(engine, this.origin, context.storageSite(this.page), data);
    } else if (data.what === 'indexedDB') {
      r = await this.page.context.indexedDB.ask(engine, this.origin, data);
    } else if (data.what === 'service') {
      const services = this.page.context.services ??= new ServiceWorkers(this.page.context);
      try { r = await services.request(this,data); }
      catch (err) { r = {error:err.message}; }
    } else r = await answer(this.page.network, this, data);
    if (!this._closed && base === this.base && engine === this.engine) { if (engine) sendAnswer(engine, data.id, r); }
  }
  _fetch(data) {
    if (!(data.kind === 'image' && data.url === this.url && this._imageResponse) &&
        this.page.network.tryFastFetch(this, data, this._streams, this.engine, this.base, this._navigation)) {
      return;
    }
    return this._fetchSlow(data);
  }
  async _fetchSlow(data) {
    const { engine, base } = this, navigation = this._navigation;
    let controller;
    // A document can still ask while its replacement is on the way. Its
    // replies must not reach the next one, which counts from 1 as well.
    const tell = r => { if (base === this.base && engine === this.engine && navigation === this._navigation) engine?.fetched(data.id, r); };
    // An image document contains one generated img. Its navigation
    // already fetched the pixels, even if the response isn't cacheable.
    const response = data.kind === 'image' && data.url === this.url && this._imageResponse;
    if (response) this._imageResponse = null;
    tell(await this.page.network.loadForPage(this, data, {
      response, allowCachedBody: true, follow: url => this.hook('mayFollow', { id: data.id, url }),
      control: c => { controller = c; this._streams.set(data.id, c); },
      part: tell,
    }));
    if (this._streams.get(data.id) === controller) this._streams.delete(data.id);
  }

  // ----------------------------------------------------------- windows
  #sameDomain(other) {
    if (this.origin === 'null' || other.origin === 'null' || this.domain !== other.domain) return false;
    if (this.origin === other.origin) return true;
    if (!this.domain) return false;
    // Require an explicit opt-in by the actual domain owner. Two
    // unrelated hosts naming a common suffix do not qualify.
    const a = new URL(this.origin), b = new URL(other.origin);
    return a.protocol === b.protocol && (a.hostname === this.domain || b.hostname === this.domain);
  }
  #windowAt(to) {
    const [kind, n, sub] = to.split(':');
    switch (kind) {
      case 'parent': return this.parent;
      case 'top': return this.page.main;
      case 'frame': return this.children.get(Number(n));
      case 'sibling': {
        const child = this.page.frameByNumber(Number(n));
        return this.parent && child?.parent === this.parent ? child : null;
      }
      case 'nested': {
        const child = this.page.frameByNumber(Number(n));
        return child?.parent?.parent === this ? child : null;
      }
      case 'popup': return this.#windows.get(Number(n))?.main;
      case 'popup-frame': return this.#windows.get(Number(n))?.frameByNumber(Number(sub));
      case 'page': { // the document that opened it is gone
        const page = this.page.browser.page(n);
        return page?.placed?.engine === this.engine ? page.main : null;
      }
      case 'opener': return this.page.openerFrame;
      case 'top-opener': return this.page.openerFrame;
    }
  }
  windowAt(to) { return this.#windowAt(to); }
  #nameOf(other) {
    if (other === this.parent) return 'parent';
    if (other.parent === this) return `frame:${other.key}`;
    if (other === this.page.main) return 'top';
    if (this.parent && other.parent === this.parent) return `sibling:${other.number}`;
    if (other.parent?.parent === this) return `nested:${other.number}`;
    if (other.page.id === this.page.opener && other.number === this.page.openerNumber) return this.main ? 'opener' : 'top-opener';
    for (const [n, p] of this.#windows) if (p === other.page) return other.main ? `popup:${n}` : `popup-frame:${n}:${other.number}`;
    return null;
  }
  // Opaque documents each have their own cluster. For site-keyed pages
  // use the same scheme and site approximation as BroadcastChannel.
  get #agentCluster() {
    const origin = this.origin;
    if (origin === 'null') return this;
    if (this.crossOriginIsolated || this.page.originClusters?.get(origin)) return origin;
    return new URL(origin).protocol + site(origin);
  }
  // Ports and broadcasts can outlive a sender. Include its browsing
  // context group and document cluster when cloning media resources.
  get mediaCluster() {
    const cluster = this.#agentCluster;
    const key = cluster === this ? `opaque:${this.id}:${this._doc}` : cluster;
    return JSON.stringify([this.page.clusterGroup ?? this.page.id, key]);
  }
  // Another window did something this document can notice.
  windowEvent(other, event) {
    const from = this.#nameOf(other);
    if (event.type === 'closed' && from?.startsWith('popup:')) this.#windows.delete(Number(from.slice(6)));
    if (!this._closed && (from || event.type === 'message')) this.engine?.fetched(-1, { window: { ...event, from } });
  }
  // A named or remote target owns fragment navigation. The requesting
  // realm has no access to the target's DOM, including the event source.
  #fragment(url, replace) {
    // A deferred iframe's placeholder has never delivered a real load.
    // Even an about:blank fragment must replace it and notify its parent.
    if (!this.base || !this.engine || this.history[this.at]?.initial ||
        !url.includes('#') || url.split('#')[0] !== this.url.split('#')[0]) return false;
    this.engine.fetched(-1, {window:{type:'fragment', url, replace}});
    return true;
  }
  // The document that asked for a navigation. A script can take the location
  // of another window of its process, which then only passes the request on.
  askedBy({ from, policy }) {
    const other = from && from !== this.id ? this.page.browser.frame(from) : null;
    const frame = other && !other.closed && (other.engine?.owner ?? other.engine) === (this.engine?.owner ?? this.engine) ? other : this;
    return { source: frame.site, policy: policy || frame.referrerPolicy, initiator: frame };
  }
  #toWindow({ to, type, ...data }) {
    const other = this.#windowAt(to);
    if (!other || other.closed) return;
    if (type === 'navigate' && !this.#mayNavigate(other, !!data.userActivation)) return;
    if ((type === 'navigate' || type === 'reload') && other.#ignores(this)) return;
    if (type === 'navigate') this.#soon(async () => {
      if (other.closed || (data.method !== 'POST' && other.#fragment(data.url, data.replace))) return;
      // Remote Location writes bypass the target's local setter. Give
      // its document the same beforeunload turn before replacement.
      const current = other._navigation, source = this.base;
      if (other.base && !await other.hook('beforeUnload').catch(() => false)) return;
      if (other.closed || current !== other._navigation || this.closed || source !== this.base) return;
      other.navigate(data.url, { ...this.askedBy(data), replace:data.replace || !other.base, method:data.method, body:data.body, contentType:data.contentType, form:data.form }).catch(() => {});
    });
    else if (type === 'reload') this.#soon(() => other.reload());
    else if (type === 'close') {
      if (!other.page.opener || !other.main || other.page === this.page && !this.#mayNavigate(other)) return;
      // Its opener sees that at once, before what is told it next.
      other.page.openerFrame?.windowEvent(other, { type: 'closing' });
      this.#soon(() => other.unloadTree().finally(() => this.page.browser.closePage(other.page)));
    } else if (type === 'message' && (data.targetOrigin === '*' || data.targetOrigin === other.origin)) other.windowEvent(this, {
      type, ...data, origin: this.origin, differentCluster: this.#agentCluster !== other.#agentCluster,
    });
  }
  // The origins around a document that a page may know. The policy of the
  // frame's element can hide its own, and with it the same one further out.
  #ancestorOrigins() {
    const {origin, ancestors = []} = this.parent, policy = this.elementPolicy;
    const hides = policy === 'no-referrer' || (policy === 'same-origin' && origin !== this.origin);
    let hidden = hides;
    return [hides ? 'null' : origin, ...ancestors.map(o => ((hidden &&= o === origin) ? 'null' : o))];
  }
  // May this document navigate the other's window?
  #mayNavigate(other, userActivation = false) {
    if (!this.sandbox) return true;
    for (let f = other; f; f = f.parent) if (f === this) return true;
    if (other.page !== this.page) return other.page.openerFrame === this && this.allows('popups');
    if (other.main && (this.allows('top-navigation') || (userActivation && this.allows('top-navigation-by-user-activation')))) return true;
    return false;
  }
  #framePermissions(allow, fullscreen) {
    this.allowFullscreenAttr = !!fullscreen;
    if (this.allowAttr === allow) return;
    this.allowAttr = allow;
    for (const item of (allow || '').split(';')) {
      const feature = item.trim().split(/\s+/)[0].toLowerCase();
      if (/^[a-z][a-z0-9-]*$/.test(feature) && !['fullscreen', 'tools', 'media-playback-while-not-visible'].includes(feature))
        this.parent.console('warning', 'Unsupported iframe permissions policy feature: ' + feature);
    }
  }
  #frame({ container, elementPolicy, key, url, html, csp, place, first, uncommitted, fromInitial, replace, object, name, width, height, zoom, hidden, margins, sandbox, allow, allowfullscreen, mime, method, body, contentType, from, policy, byScript, refused, form, timed }) {
    if (html !== null && html !== undefined && !this.#ownAddress(url)) return;
    let child = this.children.get(key), old;
    if (!child) {
      child = new Frame(this.page, { parent: this, key, name, place });
      this.children.set(key, child);
      if (!object && this.#making) {
        child.order = this.#framesMade++;
        old = this.#oldFrames?.find(o => o.order === child.order && o.name === name);
      }
      if (this.parent && (!(this.engine instanceof Seat) || this.#localRoot)) {
        child.#reserveOuter = child.#outerWindow('reserve');
      }
      this.page.emit('Page', 'Page.frameAttached', { frameId: child.id, parentFrameId: this.id });
    }
    if (object) child.object = true;
    if (!child.place && place) child.place = place;
    child.container = container;
    child.elementPolicy = elementPolicy;
    child.cspAttr = csp;
    replace ||= !!child.history[child.at]?.initial;
    if (width !== undefined) child.size = { width, height, zoom, hidden, margins };
    if (sandbox !== undefined) { child.ownSandbox = sandbox; child.flags = bothAllow(this.sandbox, sandbox); }
    if (allow !== undefined) child.#framePermissions(allow, allowfullscreen);
    child.srcAttr = url;
    if (old && child.#restore(old, url)) return;
    // Inline documents commit synchronously. An earlier queued network
    // request must not come back after that commit and replace them.
    if (refused || html != null || isBlank(url)) child.#stops++;
    if (refused) child.refuse();
    else if (html !== null && html !== undefined) child.load({ url, html, mime, replace, referrer: byScript ? child.history[child.at]?.referrer ?? '' : undefined, policies: byScript ? child.policies : undefined });
    else if (isBlank(url)) child.load({ url, html: '', uncommitted, keep: first && !object && !!place, replace });
    else if (!first && !object && !fromInitial && method !== 'POST' && child.#fragment(url,replace))
      this.engine?.fetched(-1, {frameLoaded:key, stopped:true});
    else {
      const asked = this.askedBy({ from, policy }), stops = child.#stops;
      const go = () => {
        if (stops !== child.#stops || this.children.get(key) !== child) return;
        child.navigate(url, { ...asked, replace: first || fromInitial || replace, object, method, body, contentType, form, timed }).catch(() => {});
      };
      if (first) go(); else child.#soon(go, this); // in turn with what the frame asked for itself
    }
  }
  // Takes the history of the frame that this place had. True if that
  // loads what was there instead of what the element says.
  #restore(old, url) {
    const {tabHistory} = this.page;
    // Its documents are gone, and this frame counts its own from the start.
    const gone = newId();
    this.history = old.history.filter((e, i) => !i || tabHistory.steps.includes(e.step)).map(e => ({...e, doc:gone + e.doc}));
    this.at = tabHistory.indexIn(this);
    const entry = this.history[this.at];
    this.#restored = true;
    if (!/^https?:/.test(entry.url)) return false;
    this.navigate(entry.url, { history:this.at }).catch(() => {});
    return true;
  }
  // Its parent's policies keep it from showing what it was to show.
  refuse() { this.#swapped?.(''); this._navigation++; this.commit({ url:'chrome-error://chromewebdata/', html:'', mime:'text/html', loaderId:newId(), replace:true }); }
  load({ url, html, mime = 'text/html', keep, replace, uncommitted, referrer, policies }) {
    if (this._closed || this._detached) return;
    this.#swapped?.('');
    this._navigation++;
    if (/^about:srcdoc/.test(url)) this.#srcdoc = html;
    this.page.emit('Page', 'Page.frameStartedLoading', { frameId: this.id });
    if (this.repeatsAncestor(url)) return this.#skipEmbedding(newId());
    // The empty document a frame starts with knows its parent. Another without
    // a URL of its own knows what one of another origin would.
    const {site, referrerPolicy} = this.parent;
    policies ??= this.parent.policies; // what a script made keeps its own
    referrer ??= keep ? site : /^https?:/.test(site) ? refererFor(referrerPolicy, site, new URL(url)) : null;
    this.commit({ url, html, mime, loaderId: newId(), replace: replace || !this.base, referrer, policy: referrerPolicy, keep, uncommitted, ...this.#held(policies) });
  }
  // What the page around it holds the frame's documents to, and the policies
  // that makes for one without an address of its own.
  #required() { return this.parent ? requiredPolicy(this.cspAttr, this.parent.required, this.parent.site) : null; }
  #held(csp, required = this.#required()) { return { csp: required ? [...csp, { text: required, report: false }] : csp, required }; }
  resize({ width, height, zoom, hidden, margins }) {
    this.size = { width, height, zoom, hidden, margins };
    this.lastFramePng = null;
    if (this.engine && this.base) this.call('Emulation.setDeviceMetricsOverride', this.#metrics()).catch(() => {});
  }
  setChildSight(key, on) {
    const had = this.#sightChildren.has(key);
    if (on) this.#sightChildren.add(key); else this.#sightChildren.delete(key);
    if (had !== on && this.engine && this.base) this.hook('watchFrameSight', { key, on }).catch(() => {});
    this.parent?.setChildSight(this.key, this.#sightOn || this.#sightChildren.size > 0);
  }
  updateSight(data) {
    const sameOrigin = !this.main && !this.opaque && !this.parent?.opaque && this.origin !== 'null' && this.origin === this.parent?.origin;
    const topSameOrigin = !this.main && !this.opaque && !this.page.main?.opaque && this.origin !== 'null' && this.origin === this.page.main?.origin;
    const payload = { ...data, sameOrigin, topSameOrigin };
    this.sight = payload;
    if (this.engine && this.base) this.hook('frameSight', payload).catch(() => {});
  }
  #metrics() {
    const m = this.page.metrics;
    if (this.main) return m;
    const { width = 300, height = 150, zoom = 1, hidden = false, margins: [frameMarginX, frameMarginY] = [-1, -1] } = this.size ?? {};
    return { ...m, width, height, frameZoom: zoom, frameHidden: hidden, frameMarginX, frameMarginY, deviceScaleFactor: (m.deviceScaleFactor ?? 1) * zoom };
  }
  // Map CDP quads and captured pointer positions through the same chain
  // of transforms used for hit testing, in opposite directions.
  async mapPoints(points, inverse = false) {
    if (this.main) return points;
    let input = points;
    if (inverse && !this.parent.main) input = await this.parent.mapPoints(points, true);
    const mapped = await this.parent.hook('framePoints', {key:this.key, points:input, inverse});
    if (!mapped) throw Error('Frame has no layout box');
    if (inverse || this.parent.main) return mapped;
    return this.parent.mapPoints(mapped);
  }
  async hit(x, y) {
    if (this.children.size) {
      const at = await this.hook('frameAt', { x, y });
      const child = at && this.children.get(at.key);
      if (child?.engine) {
        if (!child.children.size) return {frame:child, x:at.x, y:at.y};
        return child.hit(at.x, at.y);
      }
    }
    return { frame:this, x, y };
  }

  // -------------------------------------------------------- navigation
  #scripted(url, o) {
    // A 204, a download or a rejected request leaves this document alive.
    // Only its own latest request can clear the document.open() guard.
    const base = this.base;
    const ended = () => {
      if (o.serial && !this.closed && this.base === base)
        this.engine?.fetched(-1, {window:{type:'navigationEnded', serial:o.serial}});
    };
    // A redirect from the old document cannot displace an in-flight
    // browser navigation unless the user initiates a new navigation.
    if (!o.user && !o.method && this.#pendingNavigation?.browserInitiated &&
        this.#pendingNavigation.id === this._navigation) return ended();
    const asked = this.askedBy(o), stops = this.#stops;
    if (this.#ignores(asked.initiator)) return ended();
    this.page.emit('Page', 'Page.frameRequestedNavigation', { frameId: this.id, reason: o.reason || (o.method === 'POST' ? 'formSubmissionPost' : 'scriptInitiated'), url, disposition: 'currentTab' });
    this.#soon(() => {
      if (stops !== this.#stops || this.#ignores(asked.initiator)) return ended();
      this.navigate(url, { method: o.method, body: o.body, contentType: o.contentType, replace: o.replace, form: o.form, ...asked }).then(ended, ended);
    });
  }
  stopLoading() {
    if (!this.engine || !this.base) {
      this.stop(true);
      // The empty document it began with stays, and shows what scripts put there.
      if (this.parent && !this.base && !this._closed) this.commit({url:'about:blank', html:'', mime:'text/html', loaderId:newId(), keep:true});
      return;
    }
    return this.hook('stopLoading');
  }
  stop(loading = false, local = false) {
    const pending = this.#pendingNavigation?.id === this._navigation;
    this.#stops++;
    this.#swapped?.('');
    this._navigation++;
    this.page.network.cancel(this);
    for (const child of this.children.values()) {
      child.stopLoading()?.catch(() => {});
    }
    // The old network replies are invalid now. This document survives
    // the cancellation, so finish the requests its scripts are awaiting.
    for (const id of this._streams.keys()) this.engine?.fetched(id, { error: 'net::ERR_ABORTED', stopped: true });
    this._streams.clear();
    if (loading || pending) {
      this._stopped();
      if (!local) this.parent?.engine?.fetched(-1, { frameLoaded: this.key, stopped: true });
    }
  }
  // A page can embed a copy of itself. A second matching ancestor
  // would repeat the same document tree, even with a different fragment.
  repeatsAncestor(url) {
    if (!this.parent || url.startsWith('about:')) return false;
    const target = url.split('#', 1)[0];
    let matches = 0;
    for (let f = this.parent; f; f = f.parent)
      if (f.url.split('#', 1)[0] === target && ++matches === 2) return true;
    return false;
  }
  // No replacement document and no load or error event. A new frame
  // still needs its initial about:blank and must release its parent's load.
  #skipEmbedding(loaderId) {
    if (!this.base) this.commit({url:'about:blank', html:'', mime:'text/html', loaderId, keep:true});
    else this._stopped();
    this.parent.engine?.fetched(-1, {frameLoaded:this.key, stopped:true});
    return {loaderId, errorText:'net::ERR_ABORTED'};
  }
  // Loads a URL into the frame. Resolves once it commits (or turns out not
  // to) with {loaderId} and perhaps {errorText}; `committed` runs just before.
  async navigate(url, { timed = false, browserInitiated = false, asks = false, initiator = null, form = false, object = false, method = 'GET', body = null, contentType, replace = false, source = null, policy: askedPolicy = '', referer, history = null, cache = 'default', gesture = false, committed = () => {} } = {}) {
    if (!URL.canParse(url)) throw Object.assign(new Error('Cannot navigate to invalid URL'), { code: -32000 });
    const { page } = this;
    const loaderId = newId(), announce = () => {
      page.emit('Page', 'Page.frameStartedNavigating', { frameId: this.id, url, loaderId, navigationType: history ? 'historyDifferentDocument' : 'differentDocument' });
      page.emit('Page', 'Page.frameStartedLoading', { frameId: this.id });
    };
    // Nothing has begun until the document lets go. If it stays, its requests go on.
    const asking = asks && this.mayStay();
    if (asking) {
      const turn = ++this.#asked, before = this._navigation;
      announce();
      const goes = await this.letsGo();
      if (turn !== this.#asked || before !== this._navigation || this._closed || this._detached) return {loaderId,errorText:'net::ERR_ABORTED'};
      if (!goes) {
        page.emit('Page', 'Page.frameStoppedLoading', { frameId: this.id });
        return {loaderId,errorText:'net::ERR_ABORTED'};
      }
    }
    const n = ++this._navigation;
    if (this.#reserveOuter && !this.#outerPlace) {
      this.#outerPlace = await this.#reserveOuter;
      if (n !== this._navigation || this._closed || this._detached) return {loaderId,errorText:'net::ERR_ABORTED'};
    }
    if (this.main && page.startup) {
      await page.startup;
      if (n !== this._navigation || this._closed || this._detached) return {loaderId,errorText:'net::ERR_ABORTED'};
    }
    if (this._closed || this._detached) return {loaderId,errorText:'net::ERR_ABORTED'};
    if (history !== null && !source) referer ??= this.history[history]?.referrer || undefined;
    const start = performance.now(), gpc = this.main ? page.browser.gpc : page.gpc;
    this.#swapped?.('');
    this.#coming = n;
    page.network.cancel(this);
    if (!asking) announce();
    const stop = (errorText, message = '') => {
      // An embed shows the error page, an object what is inside it.
      if (object && object !== 'embed') {
        this._stopped();
        this.parent.engine?.fetched(-1, {frameLoaded:this.key, failed:true});
      } else if ((!this.main || this.opening) && errorText !== 'net::ERR_ABORTED') this.commit({ url: 'chrome-error://chromewebdata/', html: message, mime: 'text/html', loaderId, replace: true });
      else { this._stopped(); if (this.parent) this.parent.engine?.fetched(-1, { frameLoaded: this.key }); }
      return { loaderId, errorText };
    };
    let crossed = false, imageResponse, html = '', status = 200, endpoints = '', rawHtml = null, mime = 'text/html', charset = this.parent?.charset ?? 'UTF-8', final = url, csp = [], links = '', policy = '', refresh, lastModified, lang = '', permPolicy = [], crossOriginIsolated = false, embedderPolicy = '', originAgentCluster;
    const u = new URL(url);
    if (this.repeatsAncestor(u.href)) return this.#skipEmbedding(loaderId);
    let toldLeave = false; // once for this navigation
    const swaps = () => this.engine && (this.watchSwap || !toldLeave && this.hearsLeave());
    const swap = async () => {
      const swapped = this.watchSwap;
      const taken = swapped ? await this.#swap({url:final, crossed, csp, replace, history, smooth:!browserInitiated || history !== null}) : null;
      let leaving, left;
      if (n === this._navigation && !this._closed) {
        toldLeave = true;
        leaving = performance.now();
        await this.tellLeave();
        left = performance.now();
      }
      if (n === this._navigation && !this._closed) { this.#handover = {navigation:n, taken, told:[leaving, left]}; return true; }
      // The document stays, or yet another takes its place.
      if (!this._closed && this.engine) {
        if (swapped) {
          this.watchSwap = true;
          this.hook('pageSwap', {dropped:true}).catch(() => {});
        }
        if (toldLeave) this.tellLeave(true);
      }
      return false;
    };
    let times; // of the request, for the document
    const begin = streaming => {
      const ready = performance.now();
      this.#pendingNavigation = null;
      committed(loaderId);
      this.commit({ url: final, html, _rawHtml: rawHtml, mime, charset, loaderId, replace, history, times:times && {...times, begun:start}, referrer: referer ?? (source && /^https?:/.test(source) ? refererFor(askedPolicy, source, new URL(final)) : null), csp, links, policy, refresh, lastModified, lang, permPolicy, streaming, crossed, crossOriginIsolated, embedderPolicy, originAgentCluster, gesture, status, endpoints, required, gpc });
      this._navigationStart = start;
      this.navigationPhases = {responseMs:ready - start, commitMs:performance.now() - ready};
    };
    // The policies of the page around a frame say what it may show, and those of
    // the page that sent a form where that may go.
    const framing = (object ? this.parent?.objectPolicy : this.parent?.framePolicy) ? this.parent : null;
    const refused = async (target, asked) => framing && !await framing.hook('frameAllowed', {key:this.key, url:target, asked, object}).catch(() => true);
    if (framing && !object && u.protocol !== 'about:') {
      this.#pendingNavigation = {id:n, browserInitiated};
      const no = await refused(u.href);
      if (n !== this._navigation || this._closed) return {loaderId,errorText:'net::ERR_ABORTED'};
      if (no) return stop('net::ERR_BLOCKED_BY_CSP');
    }
    const required = this.#required(), hops = framing || form && initiator?.formPolicy ? [] : undefined;
    let told = false;
    const formed = form && initiator?.formPolicy ? initiator : null;
    // A document without an address of its own gets the policies of who made it.
    if (!/^(?:https?|file):$/.test(u.protocol)) {
      if (history !== null) csp = this.history[history]?.csp ?? [];
      else ({csp} = this.#held((u.protocol === 'blob:' ? page.context.blobPolicies(u.href) : null) ?? initiator?.policies ?? [], required));
    }
    if (u.protocol === 'about:') { if (history !== null && u.pathname === 'srcdoc') this.#srcdoc = html = this.history[history]?.html ?? ''; }
    else {
      this.navigationSource = source;
      const headers = contentType ? [['content-type', contentType]] : [];
      const encoding = (bytes, r, partial) => {
        const inherit = u.protocol === 'data:' || this.parent?.origin === new URL(r.url).origin;
        return documentEncoding(bytes, r.type, r.mime || 'text/html', inherit ? this.parent?.charset : null, partial);
      };
      const prepare = (r, report = false) => {
        times = r.times;
        const header = name => r.headers.filter(([k]) => k.toLowerCase() === name).map(([, v]) => v);
        csp = /^(?:data|blob):/.test(r.url) ? csp : [...header('content-security-policy').map(text => ({text, report:false})), ...header('content-security-policy-report-only').map(text => ({text, report:true}))];
        endpoints = header('reporting-endpoints').join();
        const broken = this.main || page.bypassCSP ? [] : ancestorsRefuse(csp, r.url, this);
        if (broken.length && !told) {
          told = true;
          // Not even the frame's own cookies go along when it isn't its site that is told.
          for (const p of broken) for (const {to, type, body} of ancestorReport(p, r.url, r.status, endpoints))
            page.network.load(this, { kind:'cspreport', url:to, method:'POST', headers:[['content-type', type]], body:Buffer.from(JSON.stringify(body)), mode:'no-cors', credentials:new URL(to).origin === new URL(r.url).origin ? 'include' : 'omit', keepalive:true, referrer:'' }).catch(() => {});
        }
        const frames = header('x-frame-options').join().trim().toLowerCase();
        const framed = r.headers.some(([k, v]) => k.toLowerCase() === 'content-security-policy' && /(?:^|[;,])\s*frame-ancestors(?:\s|;|,|$)/i.test(v));
        if (!this.main && !framed && frameOptionsRefuse(frames, r.url, this)) {
          // Streaming may probe the headers before the final response.
          // Report once, on the embedding document's live context.
          if (report) this.parent.console('error', `Refused to display '${new URL(r.url).origin}' in a frame because it set 'X-Frame-Options' to '${frames}'.`);
          return false;
        }
        final = r.url;
        crossed = r.crossed;
        status = r.status;
        if (broken.some(p => !p.report)) {
          if (report) this.parent.console('error', `Refused to frame '${new URL(r.url).origin}' because an ancestor violates the following Content Security Policy directive: "frame-ancestors".`);
          return false;
        }
        if (required && !page.bypassCSP && /^https?:/.test(r.url)) {
          if (letsBeHeld(header('allow-csp-from').join(), this.parent.origin)) ({csp} = this.#held(csp, required));
          else if (!policyCovers(required, csp, r.url)) {
            if (report) this.parent.console('error', `Refused to display '${new URL(r.url).origin}' in a frame. The embedder requires it to enforce the following Content Security Policy: '${required}'. However, the frame neither accepts that policy using the Allow-CSP-From header nor delivers a Content Security Policy which is at least as strong as that one.`);
            return false;
          }
        }
        links = header('link').join();
        policy = referrerPolicyOf(header('referrer-policy').join());
        refresh = header('refresh')[0];
        lastModified = header('last-modified')[0];
        lang = header('content-language')[0] || '';
        permPolicy = header('permissions-policy');
        const coop = (header('cross-origin-opener-policy').pop() || '').split(';')[0].trim().toLowerCase();
        const secure = trustworthy(final) && (this.main || this.parent.secure);
        embedderPolicy = secure ? embedderPolicyOf(header('cross-origin-embedder-policy')) : '';
        // https://html.spec.whatwg.org/#check-a-navigation-response's-adherence-to-its-embedder-policy
        if (!this.main && this.parent.embedderPolicy && !embedderPolicy && /^https?:/.test(r.url)) {
          if (report) this.parent.console('error', `Refused to display '${new URL(r.url).origin}' in a frame. The embedder has a Cross-Origin-Embedder-Policy, and the frame has none.`);
          return false;
        }
        crossOriginIsolated = secure && (this.main ? coop === 'same-origin' : !!this.parent?.crossOriginIsolated) && !!embedderPolicy;
        originAgentCluster = secure && (crossOriginIsolated || header('origin-agent-cluster').join().trim() !== '?0');
        mime = r.mime || 'text/html';
        return true;
      };
      // Keep the one-message path for responses that arrive together.
      // While waiting for the next chunk, let the parser run any ready
      // scripts. A replacement navigation owns a different loader.
      let timer, decoder, rawUtf8 = false, chunks = [], disabled = false, cr = '', swapping;
      const decode = (bytes, end) => {
        let text = cr + decoder.decode(bytes, {stream:!end});
        // html_feed normalizes each input. Keep CRLF together even if
        // it straddles the boundary between two network reads.
        cr = !end && text.endsWith('\r') ? '\r' : '';
        return cr ? text.slice(0, -1) : text;
      };
      const cleanRawBoundary = (bytes, end) => {
        if (typeof bytes.bytes !== 'string') return false;
        if (end) return true;
        const n = bytes.bytes.length;
        if (n === 0) return true;
        const last = bytes.bytes.charCodeAt(n - 1);
        return last < 128 && last !== 13;
      };
      const flush = (r, end) => {
        timer = null;
        if (n !== this._navigation || this._closed || disabled) return;
        const bytes = Buffer.concat(chunks);
        if (!decoder && !rawUtf8) {
          if (bytes.length < 3) return;
          const name = encoding(bytes, r, true);
          if (!name) return;
          if (!prepare(r)) {
            disabled = true;
            chunks = [];
            return;
          }
          // The parts that come meanwhile wait too.
          if (swapping || swaps()) {
            swapping ??= swap().then(() => { swapping = null; if (chunks.length) flush(r, false); });
            return;
          }
          if (name === 'UTF-8' && typeof Process !== 'undefined' && cleanRawBoundary(bytes, false)) {
            charset = name;
            rawUtf8 = true;
            rawHtml = bytes;
            begin(true);
            rawHtml = null;
          } else {
            if (!(decoder = streamDecoder(name))) {
              disabled = true;
              chunks = [];
              return;
            }
            // The complete response reports text that can't be read.
            try { html = decode(bytes, false); } catch { decoder = null; disabled = true; chunks = []; return; }
            charset = name;
            begin(true);
            html = '';
          }
        } else if (rawUtf8) {
          if (cleanRawBoundary(bytes, end)) {
            if (bytes.length || end) this.engine?.fetched(-1, {documentStream:loaderId, _rawBytes:bytes, end});
          } else {
            rawUtf8 = false;
            decoder = streamDecoder('UTF-8');
            if (decoder) decoder.started = true;
            const text = decode(bytes, end);
            if (text || end) this.engine?.fetched(-1, {documentStream:loaderId, text, end});
          }
        } else {
          const text = decode(bytes, end);
          if (text || end) this.engine?.fetched(-1, {documentStream:loaderId, text, end});
        }
        chunks = [];
      };
      const progress = (r, chunk) => {
        if (disabled) return;
        chunks.push(chunk);
        if (!timer) timer = setTimeout(() => flush(r, false), 8);
      };
      this.#pendingNavigation = {id:n, browserInitiated};
      const r = await page.network.load(this, { kind:'document', url, method, headers, body: body && bytesOf(body),
        navigation: history === null ? '' : history === this.at && !this.#restored ? 'reload' : 'history',
        referer, policy:askedPolicy, loaderId, requestId:loaderId, cache, hops, required, gpc, navInitiator:initiator, progress:object || framing || formed ? undefined : progress });
      const saved = !object && !r.error && !displayable(r); // a download isn't the frame's
      if (timed && !saved && n === this._navigation && !this._closed) this.parent?.engine?.fetched(-1, {frameTimed:[this.key, r.timed ?? null]});
      if (swapping) await swapping;
      clearTimeout(timer);
      if (n !== this._navigation || this._closed) return { loaderId, errorText: 'net::ERR_ABORTED' };
      if (!(decoder || rawUtf8)) this.#pendingNavigation = null;
      if (decoder || rawUtf8) {
        if (r.times) this.engine?.fetched(-1, {navigationTimes:r.times, stream:loaderId});
        flush(r, true);
        return { loaderId };
      }
      if (r.repeated) return this.#skipEmbedding(loaderId);
      for (const hop of hops ?? []) {
        const no = await refused(hop, u.href) || formed && !await formed.hook('formAllowed', {url:hop, asked:u.href}).catch(() => true);
        if (n !== this._navigation || this._closed) return {loaderId,errorText:'net::ERR_ABORTED'};
        if (no) return stop(formed ? 'net::ERR_ABORTED' : 'net::ERR_BLOCKED_BY_CSP');
      }
      if (r.sandboxedPDF) {
        this.parent.console('error', 'Refused to display a PDF in a sandboxed frame.');
        return stop(r.error, '<!doctype html><p>PDF blocked by frame sandbox</p>');
      }
      if (r.error) return stop(r.error);
      if (object && r.status >= 400) return stop('net::ERR_FAILED');
      if (object && !displayable(r)) return this.#skipEmbedding(loaderId);
      if (r.status === 204 || r.status === 205) return stop('net::ERR_ABORTED');
      if (!displayable(r)) {
        this.#download({ url: r.url, name: /filename="?([^";]+)/i.exec(r.disposition)?.[1], bytes: r.bytes });
        return stop('net::ERR_ABORTED');
      }
      if (!prepare(r, true)) return stop('net::ERR_BLOCKED_BY_RESPONSE');
      if (isMedia(mime)) html = '';
      else if (!mime.startsWith('image/') || isXML(mime)) {
        try {
          charset = encoding(r.bytes, r, false);
          if (charset === 'UTF-8' && /html/.test(mime) && !isXML(mime) && typeof r.bytes.bytes === 'string' && typeof Process !== 'undefined') {
            rawHtml = r.bytes;
          } else {
            html = decodeAs(r.bytes, charset);
          }
        } catch { return stop('net::ERR_FAILED'); }
      } else imageResponse = r;
    }
    if (mime.startsWith('image/') && !isXML(mime)) html = `<!doctype html><html><body ${csp?.length ? 'marginwidth="0" marginheight="0"' : 'style="margin:0"'}><img src="${escapeHTML(final)}"></body></html>`;
    else if (isMedia(mime)) html = `<!doctype html><html><head><meta name="viewport" content="width=device-width"></head><body><video controls autoplay name="media"><source src="${escapeHTML(final)}" type="${mime}"></video></body></html>`;
    else if (!/html/.test(mime) && !isXML(mime)) html = `<html><head></head><body><pre style="word-wrap: break-word; white-space: pre-wrap;">${escapeHTML(html)}</pre></body></html>`;
    if (swaps() && !await swap()) return { loaderId, errorText: 'net::ERR_ABORTED' };
    begin(false);
    this._imageResponse = imageResponse;
    return { loaderId };
  }
  // Chromium retains the newest 50 entries after dropping forward history.
  // Keep the frame history in the host so replacing the engine does not
  // discard the entries. A new document can only see a contiguous run of
  // its own origin. Never send titles, CDP identifiers or foreign states.
  #commitEntry(url, replace, history, referrer) {
    replace ||= this.#restored;
    const {at, origin} = this;
    const before = this.history[at];
    const type = history !== null ? (history === at && !this.#restored ? 'reload' : 'traverse') :
      replace || (!this.main && !before) ? 'replace' : 'push';
    const target = history === null ? null : this.history[history];
    const id = this.page.nextEntry();
    let step;
    if (target) { this.at = history; step = target.step; }
    else if (!before && !this.main) { this.at = 0; step = 0; }
    else if (before && replace) step = before.step;
    else { this.page.tabHistory.push(this,id,false); step = id; }
    const sameOrigin = e => e && !e.initial && origin !== 'null' && e.origin === origin;
    const current = {id, step, url, referrer, title:'', ...(this.policies.length && !/^https?:/.test(url) ? {csp:this.policies} : {}), ...(/^about:srcdoc/.test(url) ? {html:this.#srcdoc} : {}), doc:this._doc, origin, initial:isBlank(url) && (!before || (this.#restored && !!before.initial))};
    if (sameOrigin(target)) {
      // A restored document owns the adjacent hash and pushState entries
      // made in its previous incarnation.
      const priorDoc = target.doc;
      for (const e of this.history) if (e.doc === priorDoc && sameOrigin(e)) e.doc = this._doc;
      Object.assign(current, {id:target.id, key:target.key, navId:target.navId,
        state:target.state, navState:target.navState, scroll:target.scroll});
    } else if (type === 'replace' && sameOrigin(before)) current.key = before.key;
    this.#restored = false;
    this.#oldFrames = type === 'traverse' && target?.frames || null;
    this.history[this.at] = current;
    this.historyHead = -this.at;
    if (!before || origin === 'null') return undefined;
    let start = this.at, end = start + 1;
    while (start && sameOrigin(this.history[start - 1])) start--;
    while (sameOrigin(this.history[end])) end++;
    this.historyHead = -start;
    const describe = e => ({
      url:e.censored && e.doc !== this._doc ? null : e.url, key:e.key, id:e.navId, other:e.doc !== this._doc || undefined,
      state:e.doc === this._doc ? e.state : undefined, navState:e.navState,
      scroll:e.doc === this._doc ? e.scroll : undefined
    });
    const from = type === 'replace' && sameOrigin(before) ? describe(before) :
      type === 'reload' ? this.at - start : this.history.indexOf(before) - start;
    if (end === start + 1 && this.main && type === 'push' && url !== 'about:blank') return undefined;
    return {type, from, at:this.at - start, entries:this.history.slice(start,end).map(describe)};
  }
  #swapData(url, crossed, sandbox, replace, history) {
    const type = history !== null ? (history === this.at ? 'reload' : 'traverse') : replace ? 'replace' : 'push';
    const same = !crossed && this.origin !== 'null' && (!sandbox || sandbox.includes('allow-same-origin')) &&
      new URL(url).origin === this.origin;
    return same ? {url, type, delta:history - this.at} : null;
  }
  // The sandbox of a document with these policies in this frame.
  #sandboxWith(csp) {
    return csp.filter(p => !p.report && !p.meta).flatMap(p => p.text.split(/[;,]/)).map(d => /^\s*sandbox(?:\s+(.*))?$/is.exec(d)).filter(Boolean).reduce((s, m) => bothAllow(s, sandboxWords(m[1] ?? '')), this.flags);
  }
  #swapped = null;
  #srcdoc = ''; // the text of a frame that has it in an attribute
  #handover = null;
  // Tells the document that another takes its place, and waits for it to take
  // the pictures of a view transition, if there is one between the two.
  async #swap({url, crossed, csp, replace, history, smooth}) {
    this.watchSwap = false;
    const engine = this.engine, data = this.#swapData(url, crossed, this.#sandboxWith(csp), replace, history);
    if (data) data.smooth = smooth;
    let timer;
    const late = new Promise(done => { timer = setTimeout(done, 4000); });
    const taken = new Promise(done => { this.#swapped = done; });
    const waits = await Promise.race([this.hook('pageSwap', data).catch(() => false), late]);
    const text = waits ? await Promise.race([taken, late]) : null;
    clearTimeout(timer);
    this.#swapped = null;
    // It has been told, but may be told of another navigation yet.
    return engine === this.engine && text || null;
  }
  // Upgrade Insecure Requests §3.2–3.3: inherit policy and navigation set from
  // embedder, and add this document's own host when it enforces the directive.
  #updateUpgradePolicy(csp) {
    const own = !this.page.bypassCSP && hasUpgradeInsecureRequests(csp);
    this.upgradeInsecureRequests = own || !!this.parent?.upgradeInsecureRequests;
    let navs = this.parent?.upgradeNavigations ? new Set(this.parent.upgradeNavigations) : null;
    if (own) {
      let host = '';
      try { const u = new URL(this.site); if (/^https?:$/.test(u.protocol)) host = u.hostname; } catch {}
      if (host) { navs ??= new Set(); navs.add(host); }
    }
    this.upgradeNavigations = navs;
  }
  // Replaces the document.
  commit({ url, html, _rawHtml = null, mime, charset = 'UTF-8', loaderId, replace = false, history = null, referrer = null, csp = [], links = '', policy = '', keep = false, uncommitted = false, refresh, lastModified, lang = '', permPolicy = [], times, streaming = false, crossed = false, crossOriginIsolated = false, embedderPolicy = '', originAgentCluster, gesture = false, lazy = false, status = 0, endpoints = '', required = null, gpc = this.page.browser.gpc }) {
    this.#coming = 0;
    this.policies = csp;
    this.required = required;
    this.framePolicy = this.formPolicy = this.objectPolicy = false;
    for (const p of this.page.bypassCSP ? [] : csp) {
      if (/(?:^|[;,])\s*(?:frame-src|child-src|default-src)(?:\s|;|,|$)/i.test(p.text)) this.framePolicy = true;
      if (/(?:^|[;,])\s*form-action(?:\s|;|,|$)/i.test(p.text)) this.formPolicy = true;
      if (/(?:^|[;,])\s*(?:object-src|default-src)(?:\s|;|,|$)/i.test(p.text)) this.objectPolicy = true;
    }
    const wasInitial = !!this.history[this.at]?.initial;
    const { page } = this;
    this.cspSandboxed = csp.some(p => !p.report && !p.meta && p.text.split(/[;,]/).some(d => /^\s*sandbox(?:\s|$)/i.test(d)));
    const sandbox = this.#sandboxWith(csp);
    // Its pictures go to the next document of the same origin. A response may
    // still fail after they are taken, so they are only for that navigation.
    const handover = this.#handover?.navigation === this._navigation ? this.#handover : null, transition = handover?.taken ?? null;
    this.#handover = null;
    this.#toldLeave = false;
    if (this.watchSwap && this.engine && !keep) {
      this.watchSwap = false;
      this.hook('pageSwap', this.#swapData(url, crossed, sandbox, replace, history)).catch(() => {});
    }
    this.opening = false;
    const left = this.history[this.at];
    // What people filled in stays with the entry, for when they come back.
    if (left && !wasInitial && this.engine && !this.engine.isLazy)
      this.hook('controlsToKeep').then(controls => { if (controls) left.scroll = {...left.scroll, controls}; }).catch(() => {});
    // The window of a first empty document stays, with its listeners.
    if (!wasInitial) this.watchLeave = this.watchStay = false;
    this.navigationPhases = this.memoryBaseline = null;
    page.dropDialog(this);
    page.clearTools(this);
    let leaving = performance.now();
    this.#leave('navigated', streaming ? loaderId : undefined);
    let leftAt = performance.now();
    if (handover) [leaving, leftAt] = handover.told;
    // Window proxies belong to the document, but a popup can still
    // post back to its opener after the opener navigates. Keep those
    // routes separate from the new document's positive window numbers.
    if (this.#windows.size) {
      let key = 0;
      this.#windows = new Map([...this.#windows.values()].map(child => [--key, child]));
    }
    if (!this.main && this.base) page.dropContexts(this);
    for (const e of this.history) {
      if (e.doc === this._doc) e.censored = this.referrerPolicy === 'no-referrer';
    }
    // The element can retain its browsing context across navigations.
    // Drop the previous SVG's intrinsic size before sizing a new document.
    if (this.object && this.mime === 'image/svg+xml') {
      this.parent.engine?.fetched(-1, {frameIntrinsic:this.key, size:null});
    }
    const before = this.origin;
    this.url = url;
    this.mime = mime;
    this.charset = charset;
    this.loaderId = loaderId;
    this.referrerPolicy = policy;
    this.#updateUpgradePolicy(csp);
    this.title = '';
    this.titleDirty = false;
    this.crossOriginIsolated = crossOriginIsolated;
    // A document without a response has the policy of the one that made it.
    this.embedderPolicy = /^https?:/.test(url) ? embedderPolicy : this.parent?.embedderPolicy ?? '';
    // a frame's first document is in whatever sandbox its element says
    this.sandbox = sandbox;
    this.domain = null;
    if (this.parent && !this.opaque && /^about:/.test(url)) this.domain = this.parent.domain;
    // Another origin's document doesn't learn how big the last one was. Two
    // opaque origins are never the same, though both read 'null'.
    if (this.sized && (this.origin !== before || this.origin === 'null')) {
      this.sized = false;
      this.size = this.plainSize;
      this.parent.engine?.fetched(-1, {frameIntrinsic:this.key, size:null});
    }
    // Keep an origin's first choice for subsequent documents in this page.
    if (this.origin === 'null') originAgentCluster = true;
    else if (originAgentCluster !== undefined) {
      const clusters = page.originClusters ??= new Map();
      if (!clusters.has(this.origin)) clusters.set(this.origin, originAgentCluster);
      originAgentCluster = crossOriginIsolated || clusters.get(this.origin);
    }
    this.#start(lazy);
    if (crossOriginIsolated && this.origin !== 'null') {
      const peer = this.engine instanceof Seat
        ? (this.#localRoot ? this.parent.parent : this.main ? this.page.openerFrame : this.parent)
        : null;
      this.sharedMemory = peer?.sharedMemory && peer.origin === this.origin &&
        peer.engine?.owner === this.engine.owner ? peer.sharedMemory : new SharedMemory();
    }
    this.toolsAllowed = this.#evalToolsAllowed(permPolicy);
    this.#fullscreenHeaders = permPolicy;
    this.fullscreenAllowed = this.#evalFullscreenAllowed();
    this.blockHiddenPlayback = this.parent?.blockHiddenPlayback ||
      /(?:^|;)\s*media-playback-while-not-visible\s+'none'\s*(?:;|$)/i.test(this.allowAttr || '');
    this._lifecycle = [];
    this._loaded = false;
    this._networkIdle = false;
    this._initialBlank = keep;
    this._uncommitted = uncommitted;
    this._doc++;
    const session = this.#commitEntry(url, replace, history, referrer);
    this.base = page.nextContext(CONTEXT_STEP);
    this._mark('init');
    if (this.main) {
      page.resetScene();
      page.network.committed(loaderId);
      page.emit('Runtime', 'Runtime.executionContextsCleared', {});
      page.emit('DOM', 'DOM.documentUpdated', {});
      if (page.gpc !== gpc) { page.gpc = gpc; page.emulation.tellKept(); }
    }
    page.emit('Page', 'Page.frameNavigated', { frame: this.describe(), type: 'Navigation' });
    page.announceContexts(this);
    for (const m of this.#unnumbered?.splice(0) ?? []) this._event(m);
    this._mark('commit');
    if (this.sight) {
      const sameOrigin = !this.main && !this.opaque && !this.parent?.opaque && this.origin !== 'null' && this.origin === this.parent?.origin;
      const topSameOrigin = !this.main && !this.opaque && !this.page.main?.opaque && this.origin !== 'null' && this.origin === this.page.main?.origin;
      this.sight = { ...this.sight, sameOrigin, topSameOrigin };
    }
    // A site that nothing connects with the one before starts without a name.
    if (this.main && !page.openerFrame && !wasInitial && before !== this.origin) this.windowName = undefined;
    if (!this.main) this.ancestors = this.#ancestorOrigins();
    this.engine.commit({
      url, html, ...(_rawHtml ? { _rawHtml } : {}), ctx: this.base, ...(keep ? { keep } : {}),
      opts: {
        ...(times ? {times:{...times, begun:undefined, start:times.start - times.begun,
          ...(times.same && !wasInitial && left && before === this.origin && before !== 'null' ? {unload:[leaving - times.begun, leftAt - times.begun]} : {}), ago:performance.now() - times.begun}} : {}),
        ...(refresh ? { refresh } : {}),
        ...(transition ? { transition } : {}),
        ...(lastModified ? { lastModified } : {}),
        ...(lang ? { lang } : {}),
        toolsMeta: { frameId: this.id, docId: this._doc, pageId: page.id, toolsAllowed: this.toolsAllowed },
        ...(streaming ? {documentStream:loaderId} : {}),
        ...(page.context.services ? {service:page.context.services.commit(this)} : {}),
        ...(page.debugMask !== undefined ? { debugMask: page.debugMask } : {}),
        ...(page.asyncDepth ? { asyncDepth: page.asyncDepth } : {}),
        ...(page.violationLimits ? { violationLimits: page.violationLimits } : {}),
        hidden: page.hidden, tabBlurred: page.tabBlurred, scriptsDisabled: page.scriptsDisabled, cacheDisabled: page.network.cacheDisabled, offline: page.network.offline, tellsLocal: page.network.detailed, crossOriginIsolated: !!this.crossOriginIsolated, secure: this.secure, fullscreenAllowed: !!this.fullscreenAllowed,
        type: mime, charset, originAgentCluster, mediaCluster: this.mediaCluster,
        blockHiddenPlayback: this.blockHiddenPlayback,
        referrer: referrer && /^https?:/.test(referrer) ? referrer : '', userAgent: page.userAgent, emulated: page.emulation.for(this.origin), touch: page.touch, csp, ...(this.upgradeInsecureRequests ? { upgradeInsecure: true } : {}), ...(status ? { status } : {}), ...(endpoints ? { endpoints } : {}), ...(links ? { links } : {}), bypassCSP: page.bypassCSP, opener: this.main && page.openerFrame ? 'about:blank' : null, gesture,
        // The window of an initial empty document stays for the next one.
        ...(this.windowName !== undefined ? { windowName: this.windowName } : {}),
        initialWindow:!this.rewritten && (this.main ? wasInitial && this._doc === 2 : this._doc === 1) && !this.object && this.engine instanceof Seat &&
          this.origin !== 'null' && this.origin === (this.main ? page.popup?.origin : this.parent.origin),
        tabHistory:true, histLen:page.tabHistory.steps.length, histIndex:page.tabHistory.at, session,
        sandbox: this.sandbox, cookies: this.opaque ? [] : page.context.cookies.forScript(this.site, () => page.context.storageSite(page)),
        hostIDB: !this.opaque && this.origin !== 'null',
        localStorage: this.opaque ? [] : [...(page.context.localStorage.get(this.origin) ?? [])],
        sessionStorage: this.opaque ? [] : [...(page.sessionStorage.get(this.origin) ?? [])],
        ...(this.main ? {} : { frame: { name:this.name, parent:this.parent.site, parentIsTop:this.parent === page.main, parentOrigin:this.parent.origin, ancestors:this.ancestors, sized:!!this.sized, topHasOpener:!!page.openerFrame, object:this.object, remoteParent:this.#localRoot ? this.parent.key : 0, localLoad:!keep && !this.object && !this.#localRoot && this.engine instanceof Seat, sight: this.sight || null }, base: /^about:/.test(url) ? this.parent.site : null }),
      },
      ...page.documentSetup(this, url), metrics: this.#metrics(), layoutOff: page.layoutMode === 'off',
    });
    if (keep) this.hook('setToolMeta', { frameId: this.id, docId: this._doc, pageId: page.id, toolsAllowed: this.toolsAllowed }).catch(() => {});
    page.watchTools(this);
    page.watchScripts(this);
    page.watchStyles(this);
    page.watchDom(this);
    if (this.main) page.infoChanged();
  }
  // Is this an address that the document may have, or give what it writes?
  // Origins come from addresses, so a process can't be left to choose them.
  #ownAddress(url) {
    if (typeof url !== 'string' || !URL.canParse(url)) return false;
    if (/^about:/.test(url)) return true;
    const { origin } = new URL(url), own = /^https?:/.test(this.site) ? new URL(this.site).origin : this.origin;
    return origin === own && (origin !== 'null' || url.startsWith('blob:'));
  }
  // `how`: 0 replaces the entry, 1 adds one and 2 goes to another. Above that
  // is what did it: nothing for the History interface or a traversal, 4 for a
  // navigation to a fragment and 8 for one that the page intercepted.
  #sameDocument(url, how, delta, position) {
    if (this._closed || this._detached) return;
    if (typeof url !== 'string' || url.split('#')[0] !== this.url.split('#')[0] && (/^about:/.test(url) || !this.#ownAddress(url))) return;
    this.url = url;
    const navigationType = how & 4 ? 'fragment' : how & 8 || how === 2 ? 'other' : 'historyApi';
    how &= 3;
    const referrer = this.history[this.at]?.referrer;
    if (how === 1) {
      const id = this.page.nextEntry();
      this.page.tabHistory.push(this,id,true);
      this.history[this.at] = { id, step:id, url, referrer, title: this.title, doc: this._doc, origin:this.origin };
    } else if (how === 0) {
      const current = this.history[this.at];
      this.history[this.at] = {id:current.id, step:current.step, url, referrer, title:this.title, doc:this._doc, origin:this.origin, key:current.key};
    }
    else {
      const at = this.at + delta;
      const target = this.history[at];
      if (target?.doc === this._doc && target.url === url) {
        this.at = at;
        const tab = this.page.tabHistory;
        if (tab.steps[position]) tab.at = position;
      }
    }
    this.page.emit('Page', 'Page.navigatedWithinDocument', { frameId: this.id, url, navigationType });
    if (this.main) this.page.infoChanged();
  }
  // A document that reloads itself asks for itself. Otherwise the request is
  // the same as before.
  reload(ignoreCache = false, itself = false, asks = false) { return this.navigate(this.url, { asks, history: this.at, cache: ignoreCache ? 'reload' : 'no-cache', ...(itself ? this.askedBy({}) : {}) }).catch(() => {}); }
  shows(entry) { return entry.doc === this._doc; }
  async traverse(at, request, position) {
    const entry = this.history[at];
    if (!entry || this.closed) return false;
    const same = entry.doc === this._doc, base = this.base;
    // Going to another place in this document ends what was to replace it.
    if (same && this.#pendingNavigation?.id === this._navigation) this.stop();
    const ok = await this.hook('moveHistory', {delta:at-this.at,request,same,position});
    if (!ok || this.base !== base || this.history[at] !== entry) return false;
    if (same) return this.at === at;
    await this.navigate(entry.url, { history:at });
    return true;
  }
  describe() {
    const http = /^https?:/.test(this.site);
    return {
      id: this.id, ...(this.parent ? { parentId: this.parent.id, name: this.name } : {}), loaderId: this.loaderId, url: this.targetURL.split('#')[0], ...(this.targetURL.includes('#') ? { urlFragment: '#' + this.url.split('#').slice(1).join('#') } : {}),
      domainAndRegistry: '', securityOrigin: http ? new URL(this.site).origin : '://', mimeType: this.mime,
      secureContextType: 'Secure', crossOriginIsolatedContextType: this.crossOriginIsolated ? 'Isolated' : 'NotIsolated', gatedAPIFeatures: [],
    };
  }
  describeTree(extra = {}) {
    const children = [...this.children.values()].map(c => c.describeTree(extra));
    return { frame: this.describe(), ...extra, ...(children.length ? { childFrames: children } : {}) };
  }
  async #download({ url, name, bytes }) {
    if (!this.allows('downloads')) return;
    if (!bytes) {
      const r = await this.page.network.load(this, { kind: 'document', url });
      // An error is not the file that was asked for.
      bytes = r.error || r.status >= 400 ? null : r.bytes;
      name ||= /filename="?([^";]+)/i.exec(r.disposition ?? '')?.[1];
    }
    await this.page.browser.download(this, url, name || safeDecode(basename(new URL(url).pathname)) || 'download', bytes);
  }
}
