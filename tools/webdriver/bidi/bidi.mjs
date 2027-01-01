// The BiDi side of a session: who is subscribed to what, and the state that
// commands share. The modules hear every event of the browser in order.
import { randomUUID } from 'node:crypto';
import { fail, invalid } from './protocol.mjs';
import { BrowserModule } from './browser.mjs';
import { ContextModule } from './context.mjs';
import { EmulationModule } from './emulation.mjs';
import { InputModule } from './input.mjs';
import { LogModule } from './log.mjs';
import { NetworkModule } from './network.mjs';
import { ScriptModule } from './script.mjs';
import { StorageModule } from './storage.mjs';

export const EVENTS = {
  browsingContext: ['contextCreated', 'contextDestroyed', 'domContentLoaded', 'downloadEnd', 'downloadWillBegin', 'fragmentNavigated', 'historyUpdated',
    'load', 'navigationAborted', 'navigationCommitted', 'navigationFailed', 'navigationStarted', 'userPromptClosed', 'userPromptOpened'],
  input: ['fileDialogOpened'],
  log: ['entryAdded'],
  network: ['authRequired', 'beforeRequestSent', 'fetchError', 'responseCompleted', 'responseStarted'],
  script: ['message', 'realmCreated', 'realmDestroyed'],
};
// How long an answer waits for what a page said before it, in milliseconds.
const SOON = 1000;
// The names of events that a client gave, with those of whole modules.
const expand = names => {
  const events = new Set();
  for (const name of names) {
    const [module, event, ...rest] = name.split('.');
    if (!Object.hasOwn(EVENTS, module) || rest.length || event !== undefined && !EVENTS[module].includes(event)) throw invalid(`there is no event ${name}`);
    for (const it of event === undefined ? EVENTS[module] : [event]) events.add(`${module}.${it}`);
  }
  return events;
};

export class Bidi {
  connections = new Set();
  #subscriptions = new Map();
  constructor(session, handlers) {
    this.session = session;
    // One word for all prompts, as Classic has it, leaves out what a page says
    // as it is left. https://w3c.github.io/webdriver/#dfn-get-the-prompt-handler
    this.handlers = typeof handlers === 'string' ? { default: handlers, beforeUnload: 'accept' } : handlers;
    this.browser = new BrowserModule(this);
    this.context = new ContextModule(this);
    this.emulation = new EmulationModule(this);
    this.input = new InputModule(this);
    this.log = new LogModule(this);
    this.network = new NetworkModule(this);
    this.script = new ScriptModule(this);
    this.storage = new StorageModule(this);
    this.modules = [this.browser, this.script, this.context, this.network, this.log, this.input, this.emulation];
  }

  async start() {
    const { defaultBrowserContextId } = await this.session.cdp.send('Target.getBrowserContexts');
    await this.browser.start(defaultBrowserContextId);
  }

  // ------------------------------------------------------------- the browser
  // A page is told about once its window is known, and hears no event before.
  attached(tab) {
    tab.held = [];
    tab.known = new Promise(resolve => { tab.release = resolve; });
    for (const module of this.modules) module.attached?.(tab);
  }
  // What to do before a page's first script runs.
  async prepare(tab) {
    const { windowId } = await tab.send('Browser.getWindowForTarget', { targetId: tab.id });
    tab.window = String(windowId);
    await Promise.all(this.modules.map(module => module !== this.script && module.prepare?.(tab)));
    // Preload scripts may run at once, so they come after the rest.
    const scripts = this.script.prepare(tab);
    this.#release(tab);
    await scripts;
  }
  // What a page did by now is told before the answer to a command. A page that
  // is stopped has no more to say.
  quiet() {
    const busy = this.tabs.filter(tab => tab.logging);
    return busy.length ? this.soon(Promise.all(busy.map(tab => Promise.race([tab.logging, tab.until(() => tab.prompt || tab.closed, SOON)])))) : undefined;
  }
  soon(promise) {
    let timer;
    return Promise.race([promise, new Promise(resolve => { timer = setTimeout(resolve, SOON); })]).finally(() => clearTimeout(timer));
  }
  // A page that a script opened is there for the command after it.
  settled() { return Promise.all([...this.session.tabs.values()].filter(tab => tab.held).map(tab => tab.known)); }
  #release(tab) {
    const { held } = tab;
    if (!held) return;
    tab.held = null;
    tab.release();
    this.context.opened(tab);
    for (const [method, params] of held) this.#tell(tab, method, params);
  }
  heard(tab, method, params) {
    if (tab.held) tab.held.push([method, params]);
    else this.#tell(tab, method, params);
  }
  #tell(tab, method, params) { for (const module of this.modules) module.heard?.(tab, method, params); }
  // What the browser says that is about no page in particular.
  told(method, params) { for (const module of this.modules) module.told?.(method, params); }
  detached(tab) {
    tab.release();
    if (tab.held) return;
    for (const module of this.modules) module.detached?.(tab);
  }
  // A frame is about to go, and everything in it.
  removed(frame) {
    if (frame.tab.held) return;
    this.script.removed(frame);
    this.context.removed(frame);
  }
  end() {
    this.browser.end();
    for (const connection of [...this.connections]) connection.close();
  }

  // -------------------------------------------------------------- references
  frame(id) {
    for (const tab of this.session.tabs.values()) {
      const frame = tab.frames.get(id);
      if (frame && !frame.gone && !tab.held) return frame;
    }
    return fail('no such frame', `no context ${id}`);
  }
  top(id) {
    const frame = this.frame(id);
    if (frame.parent) throw invalid(`the context ${id} is not a top-level one`);
    return frame.tab;
  }
  get tabs() { return [...this.session.tabs.values()].filter(tab => !tab.held && !tab.closed); }

  // ----------------------------------------------------------- subscriptions
  subscribed(event, tab) {
    for (const { events, tabs, userContexts } of this.#subscriptions.values()) {
      if (!events.has(event)) continue;
      if (!tabs && !userContexts || tab && (tabs?.has(tab.id) || userContexts?.has(tab.userContext))) return true;
    }
    return false;
  }
  emit(method, params, tab) {
    if (!this.subscribed(method, tab)) return false;
    for (const connection of this.connections) connection.send({ type: 'event', method, params });
    return true;
  }
  subscribe({ events: names, contexts, userContexts }) {
    if (contexts && userContexts) throw invalid('contexts and userContexts exclude each other');
    const events = expand(names), tabs = contexts && new Set(contexts.map(id => this.frame(id).tab.id));
    for (const id of userContexts ?? []) this.browser.userContext(id);
    const before = new Map([...events].map(event => [event, new Set(this.tabs.filter(tab => this.subscribed(event, tab)))]));
    const subscription = randomUUID();
    this.#subscriptions.set(subscription, { events, tabs, userContexts: userContexts && new Set(userContexts) });
    // What is there already is told to a new subscriber.
    const fresh = event => this.tabs.filter(tab => !before.get(event).has(tab) && this.subscribed(event, tab));
    for (const [event, tell] of [['browsingContext.contextCreated', tab => this.context.existing(tab)], ['script.realmCreated', tab => this.script.existing(tab)], ['log.entryAdded', tab => this.log.existing(tab)]])
      if (events.has(event)) for (const tab of fresh(event)) tell(tab);
    return { subscription };
  }
  unsubscribe({ subscriptions, events: names }) {
    if (subscriptions) {
      const gone = new Set();
      for (const id of subscriptions) {
        if (!this.#subscriptions.has(id)) throw invalid(`there is no subscription ${id}`);
        gone.add(id);
      }
      for (const id of gone) this.#subscriptions.delete(id);
      return;
    }
    if (!names) throw invalid('neither subscriptions nor events are given');
    const events = expand(names), all = [...this.#subscriptions].filter(([, it]) => !it.tabs && !it.userContexts);
    for (const event of events) if (!all.some(([, it]) => it.events.has(event))) throw invalid(`nothing is subscribed to ${event} everywhere`);
    for (const [id, it] of all) {
      it.events = new Set([...it.events].filter(event => !events.has(event)));
      if (!it.events.size) this.#subscriptions.delete(id);
    }
  }
}
