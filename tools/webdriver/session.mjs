// A WebDriver session: the pages of one browser, the one that commands go to,
// and the frame in it.
import { randomUUID } from 'node:crypto';
import { promptHandler } from './capabilities.mjs';
import { Bidi } from './bidi/bidi.mjs';
import { WebDriverError } from './errors.mjs';
import { Tab } from './tab.mjs';

export const SCREEN = { width: 1920, height: 1080 };
const WINDOW = { width: 1280, height: 720 };

export class Session {
  id = randomUUID();
  tabs = new Map();
  documents = new Map();
  files = new Map();
  windowSize = WINDOW;
  ended = false;
  #tab = null; #frame = null; #sessions = new Map(); #tabWaits = new Set(); #queue = Promise.resolve();
  constructor(cdp, capabilities, onEnd = () => {}) {
    this.cdp = cdp;
    this.capabilities = capabilities;
    this.timeouts = { ...capabilities.timeouts };
    this.onEnd = onEnd;
    cdp.listen(message => this.#receive(message));
  }
  // `handlers` are the user prompt handlers that a BiDi client asked for.
  static async create(cdp, capabilities, onEnd, handlers) {
    const session = new Session(cdp, capabilities, onEnd);
    await cdp.send('Kitesurf.setWindowFocus', { exclusive: true });
    await cdp.send('Kitesurf.setClientEvals', { enabled: true });
    if (handlers) {
      session.bidi = new Bidi(session, handlers);
      await session.bidi.start();
    }
    await cdp.send('Target.setDiscoverTargets', { discover: true, filter: [{ type: 'page' }] });
    await cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: 'page' }, ...session.bidi ? [{ type: 'shared_worker' }, { type: 'service_worker' }] : []] });
    session.#tab = await session.open({ newWindow: true });
    return session;
  }
  // Commands run one after the other.
  serial(run) {
    const result = this.#queue.then(run);
    this.#queue = result.catch(() => {});
    return result;
  }
  #receive({ method, params, sessionId }) {
    if (method === 'closed') { this.end(); return; }
    if (sessionId) { this.#sessions.get(sessionId)?.receive(method, params); return; }
    if (method === 'Target.attachedToTarget' && params.targetInfo.type !== 'page') this.bidi.script.employ(params);
    else if (method === 'Target.attachedToTarget') {
      const tab = new Tab(this, params.targetInfo, params.sessionId);
      this.#sessions.set(params.sessionId, tab);
      this.tabs.set(tab.id, tab);
      this.bidi?.attached(tab);
      tab.ready = tab.start().catch(error => { if (!tab.closed) throw error; });
      tab.ready.catch(() => {});
    } else if (method === 'Target.detachedFromTarget' || method === 'Target.targetDestroyed') {
      const tab = [...this.tabs.values()].find(it => params.sessionId ? it.cdpSession === params.sessionId : it.id === params.targetId);
      if (!tab) { this.bidi?.script.dismiss(params.sessionId); return; }
      this.bidi?.detached(tab);
      this.tabs.delete(tab.id);
      this.#sessions.delete(tab.cdpSession);
      tab.close();
    } else this.bidi?.told(method, params);
    for (const wait of [...this.#tabWaits]) wait();
  }
  // What a worker says goes to whoever attached to it.
  adopt(cdpSession, receive) { this.#sessions.set(cdpSession, { receive }); }
  release(cdpSession) { this.#sessions.delete(cdpSession); }
  async open(options = {}) {
    const { targetId } = await this.cdp.send('Target.createTarget', { url: 'about:blank', ...options });
    while (!this.tabs.has(targetId)) await new Promise(resolve => { const wait = () => { this.#tabWaits.delete(wait); resolve(); }; this.#tabWaits.add(wait); });
    const tab = this.tabs.get(targetId);
    await tab.ready;
    tab.initial = true;
    return tab;
  }
  async resize(tab, { x, y, width, height } = {}) {
    const rect = { x: x ?? tab.rect.x, y: y ?? tab.rect.y, width: width ?? tab.rect.width, height: height ?? tab.rect.height };
    const { width: wide, height: high } = tab.viewport ?? rect, screen = tab.screen ?? SCREEN;
    await tab.send('Emulation.setDeviceMetricsOverride', {
      width: wide, height: high, deviceScaleFactor: tab.scale ?? 1, mobile: false,
      screenWidth: screen.width, screenHeight: screen.height, positionX: rect.x, positionY: rect.y,
      ...tab.orientation && { screenOrientation: tab.orientation },
    });
    tab.rect = rect;
  }

  // The top-level browsing context, and the current one.
  get tab() {
    if (!this.#tab || this.#tab.closed) throw new WebDriverError('no such window', 'the window has closed');
    return this.#tab;
  }
  get frame() {
    const { tab } = this, frame = this.#frame ?? tab.main;
    if (frame.gone) throw new WebDriverError('no such window', 'the frame has gone');
    return frame;
  }
  switchTab(tab) { this.#tab = tab; this.#frame = null; }
  switchFrame(frame) { this.#frame = frame?.parent ? frame : null; }
  switchParent() {
    const { parent, gone } = this.#frame ?? {};
    if (!this.#frame || !parent) return;
    if (gone && parent.gone) throw new WebDriverError('no such window', 'the parent frame has gone');
    this.switchFrame(parent);
  }

  // Checks a reference to a node before a document is asked for it.
  known(id, code = 'no such element', gone = 'stale element reference') {
    const document = this.documents.get(String(id).slice(0, -12));
    if (!document || document.frame !== this.frame) throw new WebDriverError(code, `unknown reference: ${id}`);
    if (!document.tab.alive(document)) throw new WebDriverError(gone, 'its document has gone');
    return document;
  }
  // Asks the current document; `id` and `element` are elements in it.
  async ask(name, args = {}) {
    for (const key of ['id', 'element']) if (args[key] !== undefined) this.known(args[key]);
    if (args.shadow !== undefined) this.known(args.shadow, 'no such shadow root', 'detached shadow root');
    return this.tab.ask(this.frame, name, args);
  }

  // What the user prompt handler does before most commands.
  async prompts(tab = this.tab) {
    const { dialog } = tab;
    if (!dialog) return;
    const how = promptHandler(this.capabilities.unhandledPromptBehavior, dialog.type);
    if (!how.ignore) await this.answer(tab, how.accept);
    if (how.notify) throw new WebDriverError('unexpected alert open', `a ${dialog.type} prompt was open: ${dialog.message}`, { text: dialog.message });
  }
  async answer(tab, accept) {
    const { dialog } = tab, text = dialog.text;
    tab.dialog = null;
    await tab.send('Page.handleJavaScriptDialog', { accept, ...accept && text !== null && { promptText: text } });
    // The script goes on from its prompt, and may open the next one.
    await tab.settle();
  }

  end() {
    if (this.ended) return;
    this.ended = true;
    this.bidi?.end();
    for (const tab of this.tabs.values()) tab.close();
    this.cdp.close();
    this.onEnd(this);
  }
}
