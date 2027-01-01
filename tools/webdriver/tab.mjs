// One page of the browser: its frames and their documents, the prompt that it
// shows, and the calls into its documents.
import { readFileSync } from 'node:fs';
import { InputState } from './actions.mjs';
import { CdpError } from './cdp.mjs';
import { WebDriverError } from './errors.mjs';
import { ELEMENT, plain, readSharedId } from './nodes.mjs';

const LIBRARY = readFileSync(new URL('./page-library.js', import.meta.url), 'utf8');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

export class Tab {
  frames = new Map();
  dialog = null;
  input = new InputState();
  // Whether its page runs, and whether it has gone.
  started = false;
  closed = false;
  // Whether it still shows the empty document that the driver opened it with.
  initial = false;
  #watchers = new Set(); #groups = 0;
  constructor(session, { targetId, browserContextId, openerId, openerFrameId }, cdpSession) {
    this.session = session;
    this.id = targetId;
    this.opener = openerFrameId ?? openerId ?? null;
    this.userContext = session.bidi?.browser.named(browserContextId);
    this.cdpSession = cdpSession;
    this.rect = { x: 0, y: 0, ...session.windowSize };
    this.state = 'normal';
  }
  send(method, params) { return this.session.cdp.send(method, params, this.cdpSession); }
  async start() {
    await Promise.all([
      this.send('Page.enable'), this.send('Page.setLifecycleEventsEnabled', { enabled: true }), this.send('Runtime.enable'),
      this.send('Page.getFrameTree').then(({ frameTree }) => this.#tree(frameTree)), this.session.resize(this),
    ]);
    await this.session.bidi?.prepare(this);
    await this.send('Runtime.runIfWaitingForDebugger');
    this.started = true;
  }
  get main() { return [...this.frames.values()].find(f => !f.parent); }
  #tree({ frame, childFrames }) {
    Object.assign(this.#frame(frame.id, frame.parentId ?? null), { loader: frame.loaderId, url: frame.url + (frame.urlFragment ?? '') });
    for (const child of childFrames ?? []) this.#tree(child);
  }
  #frame(id, parent) {
    let frame = this.frames.get(id);
    if (!frame) this.frames.set(id, frame = { id, tab: this, parent: parent ? this.frames.get(parent) ?? null : null, context: null, document: null, url: 'about:blank', loads: 0, loading: false, dom: false, loaded: false });
    return frame;
  }
  #remove(frame) {
    this.session.bidi?.removed(frame);
    this.#drop(frame);
  }
  #drop(frame) {
    for (const child of [...this.frames.values()]) if (child.parent === frame) this.#drop(child);
    this.frames.delete(frame.id);
    frame.gone = true;
    frame.context = null;
  }

  receive(method, p) {
    this.#receive(method, p);
    this.session.bidi?.heard(this, method, p);
  }
  #receive(method, p) {
    const frame = this.frames.get(p.frameId ?? p.frame?.id);
    switch (method) {
      case 'Page.frameAttached': this.#frame(p.frameId, p.parentFrameId); break;
      case 'Page.frameDetached': if (frame && p.reason !== 'swap') this.#remove(frame); break;
      case 'Page.frameNavigated': {
        const at = this.#frame(p.frame.id, p.frame.parentId);
        at.url = p.frame.url + (p.frame.urlFragment ?? '');
        if (at.loader !== p.frame.loaderId) { at.loader = p.frame.loaderId; at.dom = at.loaded = false; }
        break;
      }
      case 'Page.frameStartedLoading': case 'Page.frameRequestedNavigation': case 'Page.frameStartedNavigating':
        if (frame && !frame.loading) { frame.loading = true; frame.loads++; }
        break;
      case 'Page.frameStoppedLoading': if (frame) frame.loading = false; break;
      case 'Page.navigatedWithinDocument': if (frame) { frame.url = p.url; frame.within = (frame.within ?? 0) + 1; } break;
      case 'Page.lifecycleEvent':
        if (!frame || p.loaderId && frame.loader && p.loaderId !== frame.loader) break;
        if (p.name === 'init') frame.dom = frame.loaded = false;
        if (p.name === 'DOMContentLoaded') frame.dom = true;
        if (p.name === 'load') frame.dom = frame.loaded = true;
        break;
      case 'Runtime.executionContextCreated': {
        const { id, auxData } = p.context;
        if (!auxData?.isDefault) break;
        const at = this.#frame(auxData.frameId, null);
        at.context = id;
        at.document = null;
        break;
      }
      case 'Runtime.executionContextDestroyed':
        for (const f of this.frames.values()) if (f.context === p.executionContextId) f.context = null;
        break;
      case 'Runtime.executionContextsCleared': for (const f of this.frames.values()) f.context = null; break;
      case 'Page.javascriptDialogOpening':
        // What a page says as it leaves is only for a BiDi client to answer.
        if (p.type === 'beforeunload') { if (!this.session.bidi) this.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {}); } else this.dialog = { type: p.type, message: p.message, text: null };
        break;
      case 'Page.javascriptDialogClosed': this.dialog = null; break;
      default: return;
    }
    this.changed();
  }
  changed() { for (const watcher of [...this.#watchers]) watcher(); }
  close() { this.closed = true; for (const frame of this.frames.values()) { frame.gone = true; frame.context = null; } this.changed(); }

  // Waits until the page's state passes a test; gives back what it said, or
  // undefined when the time is up.
  until(test, ms) {
    const now = test();
    if (now) return Promise.resolve(now);
    return new Promise((resolve, reject) => {
      let timer;
      const finish = (settle, value) => { this.#watchers.delete(watcher); clearTimeout(timer); settle(value); };
      const watcher = () => { try { const value = test(); if (value) finish(resolve, value); } catch (error) { finish(reject, error); } };
      this.#watchers.add(watcher);
      if (ms !== undefined && ms !== null) timer = setTimeout(() => finish(resolve, undefined), Math.min(ms, 2 ** 31 - 1));
    });
  }
  // A prompt holds back the reply to whatever opened it. Gives undefined then.
  async race(promise) {
    promise.catch(() => {});
    if (this.dialog) return undefined;
    const stop = new AbortController();
    const opened = new Promise((resolve, reject) => {
      const watcher = () => { if (this.closed) reject(new WebDriverError('no such window', 'the window has closed')); else if (this.dialog) resolve(undefined); };
      this.#watchers.add(watcher);
      stop.signal.addEventListener('abort', () => this.#watchers.delete(watcher));
    });
    opened.catch(() => {});
    try { return await Promise.race([promise, opened]); } finally { stop.abort(); }
  }
  // Something a user does. The page may close or go elsewhere over it.
  act(method, params) { return this.race(this.send(method, params)).catch(error => { if (!this.closed && !(error instanceof CdpError && error.gone)) throw error; }); }
  // Lets the page take in what was just done to it.
  async settle() {
    const { main } = this;
    if (this.closed || this.dialog || !main?.context) return;
    await this.race(this.send('Runtime.evaluate', { expression: 'new Promise(done => setTimeout(done))', contextId: main.context, awaitPromise: true, returnByValue: true })).catch(() => {});
  }

  gone(frame) { return this.closed || frame.gone; }
  // The library in the document that a frame shows now.
  async library(frame) {
    if (!frame.context) {
      await this.until(() => this.gone(frame) || frame.context, 10000);
      if (this.gone(frame)) throw new WebDriverError('no such window', 'the frame or window has gone');
      if (!frame.context) throw new WebDriverError('unknown error', 'the frame shows no document');
    }
    const { context } = frame;
    if (frame.document?.context !== context) {
      const document = frame.document = { context };
      document.library = this.send('Runtime.evaluate', { expression: `${LIBRARY}()`, contextId: context })
        .then(({ result, exceptionDetails }) => {
          if (exceptionDetails) throw new WebDriverError('unknown error', exceptionDetails.exception?.description ?? exceptionDetails.text);
          return result.objectId;
        });
      document.library.catch(() => { if (frame.document === document) frame.document = null; });
    }
    return frame.document.library;
  }

  // The object for a node, as an argument for the document that a frame shows.
  async resolve(frame, backendNodeId, objectGroup) {
    const { object: { objectId } } = await this.send('DOM.resolveNode', { backendNodeId, executionContextId: frame.context, objectGroup });
    return { objectId };
  }
  // The same for one that a client has a reference to.
  async node(frame, id, shadow, objectGroup) {
    const it = readSharedId(id), gone = () => new WebDriverError(shadow ? 'detached shadow root' : 'stale element reference', 'the document has gone');
    if (it?.frame !== frame.id) throw new WebDriverError(shadow ? 'no such shadow root' : 'no such element', `unknown reference: ${id}`);
    if (it.loader !== frame.loader) throw gone();
    try { return await this.resolve(frame, it.backendNodeId, objectGroup); } catch (error) { throw error instanceof CdpError ? gone() : error; }
  }
  // Calls a function whose `this` is the library. Objects among its arguments
  // come from a function that gets a group for them, to be let go of after it.
  async run(frame, functionDeclaration, args = [], more = {}) {
    const objectId = await this.library(frame), objectGroup = `webdriver ${++this.#groups}`;
    try {
      const { result: { deepSerializedValue }, exceptionDetails } = await this.send('Runtime.callFunctionOn', {
        objectId, functionDeclaration, arguments: typeof args === 'function' ? await args(objectGroup) : args, objectGroup, serializationOptions: { serialization: 'deep' }, ...more,
      });
      if (exceptionDetails) throw new WebDriverError('javascript error', exceptionDetails.exception?.description ?? exceptionDetails.text);
      return plain(deepSerializedValue, context => this.session.tabs.has(context));
    } finally { this.send('Runtime.releaseObjectGroup', { objectGroup }).catch(() => {}); }
  }
  // Asks the library something, maybe about an element or a shadow root.
  // Undefined when a prompt opened meanwhile.
  async ask(frame, name, { element, shadow, ...args } = {}) {
    const reference = element ?? shadow;
    for (let attempt = 0; ; attempt++) {
      try {
        const result = await this.race(this.run(frame, 'function (name, args, node, shadow) { return this.call(name, args, node, shadow); }', async group => [
          { value: name }, { value: args }, ...reference === undefined ? [] : [await this.node(frame, reference, element === undefined, group), { value: element === undefined }],
        ]));
        return result && this.read(result);
      } catch (error) {
        // The document went away as it was asked: ask the next, unless the
        // question was about one of its nodes.
        if (!(error instanceof CdpError) || !error.gone) throw error;
        if (this.gone(frame)) throw new WebDriverError('no such window', 'the frame or window has gone');
        if (reference !== undefined) throw new WebDriverError(element === undefined ? 'detached shadow root' : 'stale element reference', 'the document has gone');
        if (attempt >= 20) throw error;
        await pause(20);
      }
    }
  }
  read(result) {
    if (!result.error) return result.value;
    const error = new WebDriverError(result.error, result.message);
    if (result.stack) error.stacktrace = result.stack;
    throw error;
  }
  // The frame that an element holds.
  async frameOf(id) {
    const { node } = await this.send('DOM.describeNode', { backendNodeId: readSharedId(id).backendNodeId });
    return this.frames.get(node.frameId ?? node.contentDocument?.frameId) ?? null;
  }
  // The frame at a place in the list of its parent's frames.
  async childAt(frame, index) {
    const owner = await this.run(frame, 'function (index) { return this.owner(index); }', [{ value: index }]);
    return owner ? this.frameOf(owner[ELEMENT]) : null;
  }
  // Where a frame's content begins, in the viewport of the whole page.
  async offset(frame) {
    let x = 0, y = 0;
    for (let f = frame; f.parent; f = f.parent) {
      const { backendNodeId } = await this.send('DOM.getFrameOwner', { frameId: f.id });
      const at = await this.run(f.parent, 'function (owner) { return this.offset(owner); }', async group => [await this.resolve(f.parent, backendNodeId, group)]);
      x += at.x; y += at.y;
    }
    return { x, y };
  }

  loaded(frame) {
    const { pageLoadStrategy } = this.session.capabilities;
    return pageLoadStrategy === 'none' || (pageLoadStrategy === 'eager' ? frame.dom : frame.loaded);
  }
  // Waits for a document as the page load strategy says.
  async load(frame, loader) {
    const { timeouts } = this.session;
    const done = await this.until(() => {
      if (this.gone(frame)) return true;
      return this.dialog || (!loader || frame.loader === loader) && this.loaded(frame);
    }, timeouts.pageLoad);
    if (!done) throw new WebDriverError('timeout', `the page did not load in ${timeouts.pageLoad} ms`);
  }
}
