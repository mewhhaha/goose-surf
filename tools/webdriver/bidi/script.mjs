// The script module: realms, what a client runs in them, the objects that it
// keeps there, and the channels that a page answers through.
// https://w3c.github.io/webdriver-bidi/#module-script
import { randomUUID } from 'node:crypto';
import { CdpError } from '../cdp.mjs';
import { readSharedId } from '../nodes.mjs';
import { BidiError, any, boolean, either, fail, invalid, isObject, list, maybe, object, one, places, string } from './protocol.mjs';
import { BUILD, channel, depths, local, ownership, plainly, remote, serialization } from './values.mjs';

const REALMS = { worker: 'dedicated-worker', shared_worker: 'shared-worker', service_worker: 'service-worker' };
const TYPES = ['window', 'dedicated-worker', 'shared-worker', 'service-worker', 'worker', 'paint-worklet', 'audio-worklet', 'worklet'];
// The end of a channel that the driver holds, and the function that the page
// gets for it.
const QUEUE = `() => {
  const waiting = [], PromiseOf = Promise;
  let wake;
  return {
    send(message) { waiting.push(message); wake?.(); },
    async next() { while (!waiting.length) await new PromiseOf(done => { wake = done; }); return waiting.shift(); },
  };
}`;
const target = (value, name) => {
  if (!isObject(value)) throw invalid(`${name} is not an object`);
  return value.context !== undefined ? object({ context: string, sandbox: maybe(string) })(value, name) : object({ realm: string })(value, name);
};
const calls = { target, awaitPromise: boolean, resultOwnership: maybe(ownership, 'none'), serializationOptions: maybe(serialization, plainly), userActivation: maybe(boolean, false) };

export class ScriptModule {
  #realms = new Map(); #handles = new Map(); #preloads = new Map();
  constructor(bidi) { this.bidi = bidi; }

  // ----------------------------------------------------------------- realms
  prepare(tab) {
    tab.realms = new Map();
    tab.preloads = new Map();
    return Promise.all([
      tab.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: 'worker' }] }),
      ...[...this.#preloads.values()].filter(preload => this.#applies(preload, tab)).map(preload => this.#install(preload, tab)),
    ]);
  }
  heard(tab, method, p) {
    if (method === 'Runtime.executionContextCreated') {
      const { id, name, origin, auxData } = p.context, frame = tab.frames.get(auxData?.frameId);
      if (!frame) return;
      const sandbox = auxData.isDefault ? undefined : name;
      const realm = { id: `${tab.id}.${id}`, type: 'window', at: tab, tab, frame, context: id, sandbox, origin: /^https?:/.test(origin) ? origin : 'null', handles: new Set(), known: false };
      this.#add(realm);
      // A world is there in every frame as soon as one frame has it. A client
      // has it where it asked for it, or where a preload script runs in it.
      const preloads = [...tab.preloads.keys()].filter(preload => (preload.sandbox || undefined) === sandbox);
      if (!sandbox || preloads.length) this.#tell(realm);
      for (const preload of preloads) if (preload.channels.length) this.#collect(realm, preload);
    } else if (method === 'Runtime.executionContextDestroyed') this.#drop(tab.realms.get(p.executionContextId));
    else if (method === 'Runtime.executionContextsCleared') for (const realm of [...tab.realms.values()]) this.#drop(realm);
    else if (method === 'Target.attachedToTarget') this.#employ(tab, tab, p);
    else if (method === 'Target.detachedFromTarget') this.#dismiss(tab, p.sessionId);
  }
  removed(frame) {
    const within = it => it && (it === frame || within(it.parent));
    for (const realm of [...frame.tab.realms.values()]) if (within(realm.frame)) this.#drop(realm);
  }
  detached(tab) {
    for (const id of [...tab.workers?.keys() ?? []]) this.#dismiss(tab, id);
    for (const realm of [...tab.realms.values()]) this.#drop(realm);
  }
  #tell(realm) {
    if (realm.known) return;
    realm.known = true;
    this.bidi.emit('script.realmCreated', this.#info(realm), realm.tab);
  }
  #add(realm) {
    realm.gone = new Promise((resolve, reject) => { realm.end = () => reject(new BidiError('no such frame', `the realm ${realm.id} has gone`)); });
    realm.gone.catch(() => {});
    this.#realms.set(realm.id, realm);
    realm.at.realms.set(realm.context, realm);
  }
  #drop(realm) {
    if (!realm) return;
    realm.end();
    this.#realms.delete(realm.id);
    realm.at.realms.delete(realm.context);
    for (const handle of realm.handles) this.#handles.delete(handle);
    if (realm.known) this.bidi.emit('script.realmDestroyed', { realm: realm.id }, realm.tab);
  }
  #info({ id, type, origin, frame, sandbox, owner }) {
    const where = { realm: id, origin, type };
    if (type !== 'window') return { ...where, ...type === 'dedicated-worker' && { owners: owner ? [owner.id] : [] } };
    return { ...where, context: frame.id, userContext: frame.tab.userContext, ...sandbox !== undefined && { sandbox } };
  }
  existing(tab) { for (const realm of this.#realms.values()) if (realm.tab === tab && realm.known) this.bidi.emit('script.realmCreated', this.#info(realm), tab); }

  // A shared worker or a service worker belongs to the browser. It is told of
  // as part of the page that it came with.
  #common = { workers: new Map(), realms: new Map() };
  employ(p) {
    const tab = this.bidi.session.tabs.get(p.targetInfo.parentFrameId);
    this.#employ(tab, this.#common, p);
  }
  dismiss(sessionId) { this.#dismiss(this.#common, sessionId); }
  // Workers hang off a page or off another worker, with a realm each.
  #employ(tab, parent, { sessionId, targetInfo }) {
    const { session } = this.bidi, worker = { tab, cdpSession: sessionId, realms: new Map(), send: (method, params) => session.cdp.send(method, params, sessionId) };
    session.adopt(sessionId, (method, p) => {
      if (method === 'Runtime.executionContextCreated') {
        const owner = [...parent.realms.values()].find(it => !it.sandbox && (parent !== tab || it.frame === (tab.frames.get(targetInfo.parentFrameId) ?? tab.main)));
        const realm = { id: `${targetInfo.targetId}.${p.context.id}`, type: REALMS[targetInfo.type], at: worker, tab, owner, context: p.context.id, origin: targetInfo.url, handles: new Set(), known: false };
        this.#add(realm);
        this.#tell(realm);
      } else if (method === 'Target.attachedToTarget') this.#employ(tab, worker, p);
      else if (method === 'Target.detachedFromTarget') this.#dismiss(worker, p.sessionId);
      else for (const module of [this.bidi.log, this.bidi.network]) module.heardWorker?.(worker, method, p);
    });
    (parent.workers ??= new Map()).set(sessionId, worker);
    const ready = [
      worker.send('Runtime.enable'), worker.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: 'worker' }] }),
      this.bidi.network.prepareWorker?.(worker), worker.send('Runtime.runIfWaitingForDebugger'),
    ];
    for (const it of ready) it?.catch(() => {});
  }
  #dismiss(parent, sessionId) {
    const worker = parent.workers?.get(sessionId);
    if (!worker) return;
    parent.workers.delete(sessionId);
    this.bidi.session.release(sessionId);
    for (const child of [...worker.workers?.keys() ?? []]) this.#dismiss(worker, child);
    for (const realm of [...worker.realms.values()]) this.#drop(realm);
  }
  realms({ context, type }) {
    const frame = context === undefined ? undefined : this.bidi.frame(context);
    const all = [...this.#realms.values()].filter(it => it.known && (!type || it.type === type) && (!frame || (it.frame ? it.frame === frame : this.#origin(it)?.frame === frame)));
    return { realms: all.map(it => this.#info(it)) };
  }
  // The window that a worker comes from.
  #origin({ owner }) { while (owner && !owner.frame) ({ owner } = owner); return owner; }

  async realm({ realm: id, context, sandbox }) {
    if (id !== undefined) return this.#realms.get(id) ?? fail('no such frame', `no realm ${id}`);
    const frame = this.bidi.frame(context), { tab } = frame;
    if (sandbox) {
      const { executionContextId } = await tab.send('Page.createIsolatedWorld', { frameId: frame.id, worldName: sandbox });
      const realm = tab.realms.get(executionContextId) ?? fail('no such frame', `the document in ${context} has gone`);
      this.#tell(realm);
      return realm;
    }
    await tab.until(() => tab.gone(frame) || frame.context, 10000);
    return tab.realms.get(frame.context) ?? fail('no such frame', `the context ${context} shows no document`);
  }
  // The page's own realm in a frame, or none.
  main(frame) { return frame.tab.realms.get(frame.context); }
  // A realm for the driver alone, where no script of the page has been.
  async aside(frame) {
    const { executionContextId } = await frame.tab.send('Page.createIsolatedWorld', { frameId: frame.id, worldName: `goose-surf driver ${this.bidi.session.id}` });
    return frame.tab.realms.get(executionContextId) ?? fail('no such frame', 'the document has gone');
  }

  // ----------------------------------------------------------------- values
  // What a remote object of the browser is to a client. It keeps the object
  // only if it wants to own it.
  value(realm, { objectId, deepSerializedValue: deep }, own = 'none') {
    const value = remote(deep);
    if (objectId && own === 'root') {
      value.handle = randomUUID();
      this.#handles.set(value.handle, { realm, objectId });
      realm.handles.add(value.handle);
    } else if (objectId) this.#release(realm, objectId);
    return value;
  }
  #release(realm, objectId) { realm.at.send('Runtime.releaseObject', { objectId }).catch(() => {}); }
  exception(realm, { text, lineNumber, columnNumber, exception, stackTrace }, own) {
    const callFrames = (stackTrace?.callFrames ?? []).map(({ functionName, lineNumber, columnNumber, url }) => ({ functionName, lineNumber, columnNumber, url }));
    return {
      columnNumber: Math.max(0, columnNumber), lineNumber: Math.max(0, lineNumber), exception: this.value(realm, exception, own), stackTrace: { callFrames },
      text: exception.description?.split('\n')[0] ?? (exception.value === undefined ? text : String(exception.value)),
    };
  }
  // Gives a value that is in a realm in another form.
  async again(realm, objectId, options = plainly) {
    const { result } = await realm.at.send('Runtime.callFunctionOn', { objectId, functionDeclaration: 'function () { return this; }', serializationOptions: depths(options) });
    return result;
  }
  // The object that a reference is to, for use in a realm.
  async object(realm, { sharedId, handle, channel }) {
    if (channel) return this.#channel(realm, channel);
    if (sharedId === undefined) {
      const held = this.#handles.get(handle);
      return held?.realm === realm ? held.objectId : fail('no such handle', `no handle ${handle}`);
    }
    const it = readSharedId(sharedId), { frame } = realm;
    if (!it || !frame || it.frame !== frame.id || frame.loader && it.loader !== frame.loader) fail('no such node', `no node ${sharedId}`);
    try {
      const { object: { objectId } } = await frame.tab.send('DOM.resolveNode', { backendNodeId: it.backendNodeId, executionContextId: realm.context });
      return objectId;
    } catch (error) {
      if (error instanceof CdpError && !error.gone) fail('no such node', `no node ${sharedId}`);
      throw error;
    }
  }

  // ---------------------------------------------------------------- running
  #answer(realm, { result, exceptionDetails }, own) {
    if (exceptionDetails) return { type: 'exception', exceptionDetails: this.exception(realm, exceptionDetails, own), realm: realm.id };
    return { type: 'success', result: this.value(realm, result, own), realm: realm.id };
  }
  // A realm that goes takes with it what was still running there.
  async #run(realm, method, params) {
    try {
      const said = await Promise.race([realm.at.send(method, params), realm.gone]);
      await this.#heard(realm);
      return said;
    } catch (error) {
      if (error instanceof CdpError && /serialized/.test(error.message)) fail('unknown error', 'the value cannot be serialized');
      throw error;
    }
  }
  async evaluate({ expression, target, awaitPromise, resultOwnership, serializationOptions, userActivation }) {
    const realm = await this.realm(target);
    const said = await this.#run(realm, 'Runtime.evaluate', {
      expression, contextId: realm.context, awaitPromise, userGesture: userActivation, serializationOptions: depths(serializationOptions),
    });
    return this.#answer(realm, said, resultOwnership);
  }
  async call({ functionDeclaration, target, awaitPromise, resultOwnership, serializationOptions, userActivation, arguments: args = [], this: self = { type: 'undefined' } }) {
    const references = [], read = local(references), told = [read(self, 'this'), ...args.map((it, i) => read(it, `arguments[${i}]`))];
    const realm = await this.realm(target), objects = [];
    for (const reference of references) objects.push(await this.object(realm, reference));
    const said = await this.#run(realm, 'Runtime.callFunctionOn', {
      functionDeclaration: `(told, ...references) => { const [self, ...args] = (${BUILD})(told, references); return (${functionDeclaration}\n).apply(self, args); }`,
      executionContextId: realm.context, arguments: [{ value: told }, ...objects.map(objectId => ({ objectId }))],
      awaitPromise, userGesture: userActivation, serializationOptions: depths(serializationOptions),
    });
    return this.#answer(realm, said, resultOwnership);
  }
  async disown({ handles, target }) {
    const realm = await this.realm(target);
    for (const handle of handles) {
      const held = this.#handles.get(handle);
      if (held?.realm !== realm) continue;
      this.#handles.delete(handle);
      realm.handles.delete(handle);
      this.#release(realm, held.objectId);
    }
  }

  // --------------------------------------------------------------- channels
  async #channel(realm, params) {
    const { result: { objectId } } = await realm.at.send('Runtime.callFunctionOn', { functionDeclaration: QUEUE, executionContextId: realm.context });
    this.#listen(realm, objectId, params);
    const { result } = await realm.at.send('Runtime.callFunctionOn', { objectId, functionDeclaration: 'function () { const { send } = this; return message => { send(message); }; }' });
    return result.objectId;
  }
  // What a call said through a channel is told before the call is answered.
  async #heard(realm) {
    if (realm.messages === undefined) return;
    for (let before; before !== realm.messages;) {
      before = realm.messages;
      await this.bidi.soon(realm.at.send('Runtime.evaluate', { expression: '0', contextId: realm.context })).catch(() => {});
    }
  }
  // Tells of every message of a channel, for as long as its realm is there.
  async #listen(realm, objectId, { channel, serializationOptions, ownership }) {
    realm.messages ??= 0;
    try {
      for (;;) {
        const { result, exceptionDetails } = await realm.at.send('Runtime.callFunctionOn', { objectId, functionDeclaration: 'function () { return this.next(); }', awaitPromise: true, serializationOptions: depths(serializationOptions) });
        realm.messages++;
        if (exceptionDetails) continue;
        const source = { realm: realm.id, ...realm.frame && { context: realm.frame.id, userContext: realm.tab.userContext } };
        this.bidi.emit('script.message', { channel, data: this.value(realm, result, ownership), source }, realm.tab);
      }
    } catch {}
  }

  // -------------------------------------------------------- preload scripts
  #applies({ tabs, userContexts }, tab) { return (!tabs || tabs.has(tab.id)) && (!userContexts || userContexts.has(tab.userContext)); }
  // The channels of a preload script are its only arguments. The driver picks
  // up its ends of them when it hears of the realm.
  #source({ functionDeclaration, channels, key }) {
    if (!channels.length) return `(${functionDeclaration}\n)();`;
    return `{ const queues = [${channels.map(() => `(${QUEUE})()`).join(', ')}]; Object.defineProperty(globalThis, ${JSON.stringify(key)}, { value: queues, configurable: true });
      (${functionDeclaration}\n)(...queues.map(({ send }) => message => { send(message); })); }`;
  }
  async #install(preload, tab) {
    tab.preloads.set(preload, null);
    const { identifier } = await tab.send('Page.addScriptToEvaluateOnNewDocument', { source: this.#source(preload), runImmediately: !!tab.held, popups: !preload.tabs, ...preload.sandbox && { worldName: preload.sandbox } });
    if (tab.preloads.has(preload)) tab.preloads.set(preload, identifier);
    else await tab.send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
  }
  async #collect(realm, { channels, key }) {
    try {
      for (const [i, params] of channels.entries()) {
        const { result } = await realm.at.send('Runtime.evaluate', { contextId: realm.context, expression: `globalThis[${JSON.stringify(key)}]?.[${i}]` });
        if (result.objectId) this.#listen(realm, result.objectId, params);
      }
      await realm.at.send('Runtime.evaluate', { contextId: realm.context, expression: `delete globalThis[${JSON.stringify(key)}]` });
    } catch {}
  }
  async add({ functionDeclaration, arguments: args = [], contexts, userContexts, sandbox }) {
    const channels = args.map((it, i) => {
      if (!isObject(it) || it.type !== 'channel') throw invalid(`arguments[${i}] is not a channel`);
      return channel(it.value, `arguments[${i}].value`);
    });
    const tabs = contexts && new Set(contexts.map(id => this.bidi.top(id).id));
    for (const id of userContexts ?? []) this.bidi.browser.userContext(id);
    const id = randomUUID(), preload = { functionDeclaration, channels, tabs, userContexts: userContexts && new Set(userContexts), sandbox, key: `goose-surf ${id}` };
    this.#preloads.set(id, preload);
    await Promise.all([...this.bidi.session.tabs.values()].filter(tab => tab.preloads && !tab.closed && this.#applies(preload, tab)).map(tab => this.#install(preload, tab)));
    return { script: id };
  }
  async remove({ script }) {
    const preload = this.#preloads.get(script) ?? fail('no such script', `no preload script ${script}`);
    this.#preloads.delete(script);
    await Promise.all([...this.bidi.session.tabs.values()].filter(tab => tab.preloads?.get(preload)).map(tab => {
      const identifier = tab.preloads.get(preload);
      tab.preloads.delete(preload);
      return tab.send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
    }));
  }
}

export default {
  'script.addPreloadScript': {
    params: { functionDeclaration: string, arguments: maybe(list(any)), sandbox: maybe(string), ...places },
    run: (bidi, params) => bidi.script.add(either(params)),
  },
  'script.callFunction': { params: { functionDeclaration: string, arguments: maybe(list(any)), this: maybe(any), ...calls }, run: (bidi, params) => bidi.script.call(params) },
  'script.disown': { params: { handles: list(string), target }, run: (bidi, params) => bidi.script.disown(params) },
  'script.evaluate': { params: { expression: string, ...calls }, run: (bidi, params) => bidi.script.evaluate(params) },
  'script.getRealms': { params: { context: maybe(string), type: maybe(one(...TYPES)) }, run: (bidi, params) => bidi.script.realms(params) },
  'script.removePreloadScript': { params: { script: string }, run: (bidi, params) => bidi.script.remove(params) },
};
