// The browsingContext module: the tree of pages and frames, where they go,
// the prompts that they open, and pictures of them.
// https://w3c.github.io/webdriver-bidi/#module-browsingContext
import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { printing, repack } from '../pictures.mjs';
import { any, BidiError, boolean, fail, integer, invalid, isObject, list, maybe, nullable, number, object, one, places, string, unsigned, unsupported, variant } from './protocol.mjs';
import { depths, plainly, remote, serialization } from './values.mjs';

const ERROR_PAGE = 'chrome-error://chromewebdata/';
// How long a navigation that nobody waits for may take to be refused once its
// response has begun, in milliseconds.
const SLOW = 250;
// How much of a page its margins leave at least, in inches.
const LEAST = 1 / 72;
// The most pixels that a picture may have on a side, and altogether.
const SIDE = 32767, PIXELS = 2 ** 28;

// Of the empty document in a new context nothing is told.
const EMPTY = { committed: true, dom: true, loaded: true, quiet: true };

// Finds nodes below the given ones. It runs where no script of the page does.
const LOCATE = `(locator, most, ...roots) => {
  const { type, value } = locator, found = [], upper = text => locator.ignoreCase ? text.toUpperCase() : text;
  const seek = (nodes, depth) => {
    const list = [];
    for (const node of nodes) {
      if (node.nodeType === 9 || node.nodeType === 11) { list.push(...seek(node.children, depth)); continue; }
      // Only elements of HTML have an inner text.
      const text = upper(node.innerText ?? node.textContent), wanted = upper(value);
      if (!text.includes(wanted)) continue;
      const within = node.children.length && depth !== 0 ? seek(node.children, depth === null ? null : depth - 1) : [];
      if (within.length) list.push(...within);
      else if (locator.matchType !== 'full' || text === wanted) list.push(node);
    }
    return list;
  };
  if (!roots.length) roots = [document];
  for (const root of roots) if (![1, 9, 11].includes(root.nodeType)) return 'invalid argument';
  try {
    if (type === 'css') for (const root of roots) found.push(...root.querySelectorAll(value));
    else if (type === 'innerText') found.push(...seek(roots, locator.maxDepth ?? null));
    else for (const root of roots) {
      const nodes = document.evaluate(value, root, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
      for (let i = 0; i < nodes.snapshotLength; i++) found.push(nodes.snapshotItem(i));
    }
  } catch (error) { return error?.name === 'SyntaxError' || error?.name === 'TypeError' ? 'invalid selector' : 'unknown error'; }
  return most ? found.slice(0, most) : found;
}`;

export class ContextModule {
  constructor(bidi) { this.bidi = bidi; }

  // ------------------------------------------------------------- the tree
  info(frame, depth = Infinity, parent = true) {
    const { tab } = frame, children = depth > 0 ? [...tab.frames.values()].filter(it => it.parent === frame).map(it => this.info(it, depth - 1, false)) : null;
    return {
      children, clientWindow: tab.window, context: frame.id, originalOpener: tab.opener, url: frame.url, userContext: tab.userContext,
      ...parent && { parent: frame.parent?.id ?? null },
    };
  }
  tree({ maxDepth = Infinity, root }) {
    const frames = root === undefined ? this.bidi.tabs.map(tab => tab.main) : [this.bidi.frame(root)];
    return { contexts: frames.map(frame => this.info(frame, maxDepth)) };
  }
  // Every context begins with an empty document, wherever it goes next.
  #created(frame) {
    frame.told = true;
    this.bidi.emit('browsingContext.contextCreated', { ...this.info(frame, 0), url: 'about:blank' }, frame.tab);
  }
  opened(tab) {
    // Nobody went to the empty document that a page begins with.
    const { main } = tab;
    main.shown ??= { id: main.loader, url: main.url, frame: main, ...EMPTY };
    for (const frame of tab.frames.values()) if (!frame.told) this.#created(frame);
  }
  existing(tab) { for (const frame of tab.frames.values()) this.bidi.emit('browsingContext.contextCreated', this.info(frame, 0), tab); }
  // A frame goes with everything in it, which is told of once.
  removed(frame) {
    const { tab } = frame;
    if (frame.told) this.bidi.emit('browsingContext.contextDestroyed', this.info(frame), tab);
    this.#leave(frame);
  }
  #leave(frame) {
    for (const child of frame.tab.frames.values()) if (child.parent === frame) this.#leave(child);
    this.#end(frame.pending, 'aborted');
    this.#end(frame.shown, 'aborted');
  }
  detached(tab) { if (tab.main) this.removed(tab.main); }

  // ----------------------------------------------------------- navigations
  #tell(event, frame, { id, url }) {
    this.bidi.emit(`browsingContext.${event}`, { context: frame.id, navigation: id, timestamp: Date.now(), url, userContext: frame.tab.userContext }, frame.tab);
  }
  // A navigation is over when its document has loaded, or when it will not.
  // `page` is whether a script of the page went elsewhere.
  #end(navigation, how, page = false) {
    if (!navigation || navigation.loaded || navigation.ended) return;
    navigation.ended = how;
    navigation.left = page && navigation.committed;
    if (how !== 'download') this.#tell(how === 'failed' ? 'navigationFailed' : 'navigationAborted', navigation.frame, navigation);
  }
  heard(tab, method, p) {
    const frame = tab.frames.get(p.frameId ?? p.frame?.id);
    switch (method) {
      case 'Page.frameAttached': if (frame && !frame.told) this.#created(frame); return;
      case 'Page.frameRequestedNavigation': if (frame) frame.asked = true; return;
      case 'Page.frameStartedNavigating': {
        if (!frame) return;
        this.#end(frame.pending, 'aborted');
        frame.pending = frame.latest = { id: p.loaderId, url: p.url, frame, page: !!frame.asked };
        frame.asked = false;
        this.#tell('navigationStarted', frame, frame.pending);
        break;
      }
      case 'Page.frameNavigated': if (frame) this.#shown(frame, p.frame); break;
      // It came to nothing: the page stays as it is.
      case 'Page.frameStoppedLoading': if (frame?.pending) { this.#end(frame.pending, 'failed'); frame.pending = null; } break;
      // Its headers are there, if not yet the document.
      case 'Network.responseReceived': if (frame?.pending?.id !== p.requestId) return; frame.pending.answered = true; break;
      // What is written into an empty document loads as any other does.
      case 'Page.documentOpened': {
        if (!frame) return;
        if (frame.shown) frame.shown.quiet = false;
        this.#updated(frame, p.frame.url);
        return;
      }
      case 'Page.navigatedWithinDocument': {
        if (!frame) return;
        if (p.navigationType === 'fragment') this.#tell('fragmentNavigated', frame, frame.fragment = { id: randomUUID(), url: p.url });
        else this.#updated(frame, p.url);
        break;
      }
      case 'Page.lifecycleEvent': {
        const how = { DOMContentLoaded: 'dom', load: 'loaded' }[p.name];
        if (!frame || !how) return;
        const { shown } = frame;
        if (!shown || shown.id !== p.loaderId || shown.quiet) return;
        shown[how] = true;
        this.#tell(how === 'dom' ? 'domContentLoaded' : 'load', frame, { ...shown, url: frame.url });
        break;
      }
      case 'Page.javascriptDialogOpening': this.#prompted(tab, p); return;
      case 'Page.javascriptDialogClosed': this.#closed(tab, p); break;
      default: return;
    }
    tab.changed();
  }
  #updated(frame, url) { this.bidi.emit('browsingContext.historyUpdated', { context: frame.id, timestamp: Date.now(), url, userContext: frame.tab.userContext }, frame.tab); }
  #shown(frame, { loaderId, url, urlFragment = '' }) {
    const { pending, shown } = frame, to = url + urlFragment;
    if (url === ERROR_PAGE) { this.#end(pending, 'failed'); frame.pending = null; }
    if (shown?.id === loaderId) return;
    const navigation = pending?.id === loaderId ? pending : { id: loaderId, frame };
    this.#end(shown, 'aborted', navigation.page);
    if (navigation === pending) frame.pending = null;
    else if (!shown && to === 'about:blank') Object.assign(navigation, EMPTY);
    frame.shown = navigation;
    if (navigation.ended) return;
    navigation.url = to;
    navigation.committed = true;
    if (navigation === pending) this.#tell('navigationCommitted', frame, navigation);
    // The first page takes the place of the empty one.
    if (navigation === pending && !frame.parent && frame.tab.initial) {
      frame.tab.initial = false;
      frame.tab.send('Page.resetNavigationHistory').catch(() => {});
    }
  }
  async #finish(navigation, wait) {
    const { tab } = navigation.frame, at = { none: 'committed', interactive: 'dom', complete: 'loaded' }[wait];
    const over = () => navigation[at] || navigation.ended;
    if (wait === 'none') {
      await tab.until(() => over() || navigation.answered);
      // A document can be long in coming, but not the refusal of one.
      await tab.until(over, SLOW);
    } else await tab.until(over);
    if (navigation.ended && navigation.ended !== 'download' && !navigation.left) fail('unknown error', `${navigation.url}: ${navigation.why ?? `the navigation was ${navigation.ended === 'failed' ? 'refused' : 'given up'}`}`);
    return { navigation: navigation.id, url: navigation.url };
  }
  async #base(frame) {
    const realm = await this.bidi.script.aside(frame);
    const { result } = await frame.tab.send('Runtime.evaluate', { contextId: realm.context, expression: 'document.baseURI', returnByValue: true });
    return result.value;
  }
  async navigate({ context, url, wait }) {
    const frame = this.bidi.frame(context), { tab } = frame;
    const to = URL.canParse(url) ? url : await this.#base(frame).then(base => URL.canParse(url, base) ? new URL(url, base).href : fail('invalid argument', `${url} is not a URL`));
    return this.#go(frame, { url: to }, wait);
  }
  async #go(frame, params, wait) {
    const { tab } = frame;
    frame.asked = false;
    const { latest } = frame, begun = () => frame.latest !== latest && !frame.latest.page && frame.latest;
    const said = tab.send('Page.navigate', { frameId: frame.id, ...params });
    // The answer can wait for a document that never comes. The event does not.
    const navigation = await Promise.race([said.then(({ loaderId }) => loaderId ? begun() : null), tab.until(() => begun() || tab.gone(frame) && fail('no such frame', 'the context has gone'))]);
    if (navigation === null) return { navigation: frame.fragment?.id ?? null, url: frame.url };
    if (!navigation) fail('unknown error', `${params.url}: another navigation took its place`);
    said.then(({ errorText }) => { navigation.why = errorText; }).catch(() => {});
    try { return await this.#finish(navigation, wait); } catch (error) {
      if (navigation.ended === 'failed') await this.bidi.soon(said);
      throw navigation.why ? new BidiError(error.code, `${navigation.url}: ${navigation.why}`) : error;
    }
  }
  async reload({ context, ignoreCache, wait }) {
    const frame = this.bidi.frame(context), { tab, latest } = frame;
    if (frame.parent) return this.#go(frame, { url: frame.url }, wait);
    frame.asked = false;
    await tab.send('Page.reload', { ignoreCache });
    await tab.until(() => frame.latest !== latest || tab.gone(frame));
    return this.#finish(frame.latest === latest ? fail('unknown error', 'the page has closed') : frame.latest, wait);
  }
  async traverse({ context, delta }) {
    const tab = this.bidi.top(context), { currentIndex, entries } = await tab.send('Page.getNavigationHistory');
    const entry = entries[currentIndex + delta] ?? fail('no such history entry', `there is no entry ${delta} away`);
    if (delta) await tab.send('Page.navigateToHistoryEntry', { entryId: entry.id });
  }

  // ------------------------------------------------------------- downloads
  #downloads = new Map();
  told(method, p) {
    if (method === 'Browser.downloadWillBegin') {
      const frames = this.bidi.tabs.flatMap(tab => [...tab.frames.values()]), known = id => frames.find(it => it.id === id);
      const into = known(p.frameId);
      if (!into) return;
      // A window that opened for a file has nothing to show. The page with the
      // link is the one that loads the file, and that hears of it.
      const { pending, tab } = into, frame = !into.parent && pending && into.shown?.quiet && known(tab.opener) || into;
      if (frame !== into) this.#tell('navigationStarted', frame, pending);
      // A link to a file to keep is no navigation, but an answer that is one
      // ends the navigation that asked for it.
      const download = { frame, id: p.guid, url: p.url, navigation: pending?.id ?? null };
      this.#downloads.set(p.guid, download);
      this.#end(pending, 'download');
      this.#download('WillBegin', download, { suggestedFilename: p.suggestedFilename });
      tab.changed();
    } else if (method === 'Browser.downloadProgress' && p.state !== 'inProgress') {
      const download = this.#downloads.get(p.guid);
      if (!download) return;
      this.#downloads.delete(p.guid);
      this.#download('End', download, p.state === 'completed' ? { status: 'complete', filepath: p.filePath ?? null } : { status: 'canceled' });
    }
  }
  #download(event, { frame, id, url, navigation }, more) {
    this.bidi.emit(`browsingContext.download${event}`, { context: frame.id, download: id, navigation, timestamp: Date.now(), url, userContext: frame.tab.userContext, ...more }, frame.tab);
  }

  // --------------------------------------------------------------- prompts
  #prompted(tab, { frameId, type, message, defaultPrompt }) {
    const handler = this.bidi.browser.handler(tab, type);
    tab.prompt = { frame: frameId, type };
    this.bidi.emit('browsingContext.userPromptOpened', { context: frameId, handler, message, type, userContext: tab.userContext, ...type === 'prompt' && { defaultValue: defaultPrompt } }, tab);
    if (handler !== 'ignore') this.#answer(tab, handler === 'accept').catch(() => {});
  }
  #answer(tab, accept, userText) {
    tab.prompt.text = userText;
    return tab.send('Page.handleJavaScriptDialog', { accept, promptText: userText ?? '' });
  }
  #closed(tab, { result: accepted }) {
    const { prompt } = tab;
    if (!prompt) return;
    tab.prompt = null;
    if (prompt.type === 'beforeunload' && !accepted) tab.stays = true;
    const userText = accepted && prompt.type === 'prompt' ? prompt.text : undefined;
    this.bidi.emit('browsingContext.userPromptClosed', { accepted, context: prompt.frame, type: prompt.type, userContext: tab.userContext, ...userText !== undefined && { userText } }, tab);
  }
  async handle({ context, accept, userText }) {
    const { tab } = this.bidi.frame(context);
    if (!tab.prompt) fail('no such alert', 'no prompt is open');
    await this.#answer(tab, accept, userText);
  }

  // ----------------------------------------------------------------- pages
  async create({ type, referenceContext, background, userContext }) {
    const beside = referenceContext === undefined ? undefined : this.bidi.top(referenceContext);
    const { id } = this.bidi.browser.userContext(userContext ?? beside?.userContext ?? 'default');
    const tab = await this.bidi.session.open({ newWindow: type === 'window', background, browserContextId: id });
    if (background) this.bidi.browser.behind(tab); else this.bidi.browser.front(tab);
    return { context: tab.id, userContext: tab.userContext };
  }
  // There is nothing that could record a page.
  record({ context, destinationFolder }) {
    this.bidi.top(context);
    if (destinationFolder !== undefined && !statSync(destinationFolder, { throwIfNoEntry: false })?.isDirectory()) throw invalid(`${destinationFolder} is not a folder`);
    throw unsupported('pages are not recorded');
  }
  async close({ context, promptUnload }) {
    const tab = this.bidi.top(context);
    tab.stays = false;
    if (promptUnload) tab.send('Page.close').catch(() => {});
    else await this.bidi.session.cdp.send('Target.closeTarget', { targetId: tab.id });
    await tab.until(() => tab.closed || tab.stays);
  }
  async activate({ context }) {
    const tab = this.bidi.top(context);
    this.bidi.browser.front(tab);
    await tab.send('Page.bringToFront');
  }
  async #viewport(tab, { viewport, devicePixelRatio }) {
    if (viewport !== undefined) tab.viewport = viewport;
    if (devicePixelRatio !== undefined) tab.scale = devicePixelRatio;
    await tab.session.resize(tab);
  }
  #viewports = new Map();
  prepare(tab) { return this.#viewport(tab, this.#viewports.get(tab.userContext) ?? {}); }
  async setViewport({ context, userContexts, ...how }) {
    if ((context === undefined) === (userContexts === undefined)) throw invalid('one of context and userContexts is needed');
    if (context !== undefined) return this.#viewport(this.bidi.top(context), how);
    for (const id of userContexts) this.bidi.browser.userContext(id);
    for (const id of userContexts) this.#viewports.set(id, { ...this.#viewports.get(id), ...how });
    await Promise.all(this.bidi.tabs.filter(tab => userContexts.includes(tab.userContext)).map(tab => this.#viewport(tab, how)));
  }

  // -------------------------------------------------------------- pictures
  async #measure(frame, functionDeclaration, args = []) {
    const realm = await this.bidi.script.aside(frame), objects = [];
    for (const it of args) objects.push({ objectId: await this.bidi.script.object(realm, it) });
    const { result, exceptionDetails } = await frame.tab.send('Runtime.callFunctionOn', { functionDeclaration, executionContextId: realm.context, arguments: objects, returnByValue: true });
    if (exceptionDetails) fail('unknown error', exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  }
  async picture({ context, origin, clip, format, imageSize = {} }) {
    const frame = this.bidi.frame(context), { tab } = frame, whole = origin === 'document';
    const view = await this.#measure(frame, `() => {
      const { scrollX: x, scrollY: y, visualViewport: { width, height }, devicePixelRatio: scale } = window, root = document.documentElement;
      return { x, y, width, height, scale, wide: Math.max(root?.scrollWidth ?? 0, width), high: Math.max(root?.scrollHeight ?? 0, height) };
    }`);
    let box = whole ? { x: 0, y: 0, width: view.wide, height: view.high } : { x: 0, y: 0, width: view.width, height: view.height };
    if (clip) {
      let part = clip;
      if (clip.type === 'element') {
        part = await this.#measure(frame, `element => { if (element.nodeType !== 1) return null; const { x, y, width, height } = element.getBoundingClientRect(); return { x, y, width, height }; }`, [clip.element]);
        if (!part) fail('no such element', 'the node is not an element');
        if (whole) part = { ...part, x: part.x + view.x, y: part.y + view.y };
      } else if (part.width < 0 || part.height < 0) part = { x: Math.min(part.x, part.x + part.width), y: Math.min(part.y, part.y + part.height), width: Math.abs(part.width), height: Math.abs(part.height) };
      const x = Math.max(box.x, part.x), y = Math.max(box.y, part.y);
      box = { x, y, width: Math.min(box.x + box.width, part.x + part.width) - x, height: Math.min(box.y + box.height, part.y + part.height) - y };
      if (!(box.width > 0 && box.height > 0)) fail('unable to capture screen', 'nothing is there to see');
    }
    const width = box.width * view.scale, height = box.height * view.scale;
    if (width > SIDE || height > SIDE || width * height > PIXELS) throw unsupported('the picture is too large');
    const scale = Math.min(1, (imageSize.maxWidth ?? Infinity) / width, (imageSize.maxHeight ?? Infinity) / height);
    // The browser counts from the corner of the page's document, or from what
    // is in view of it.
    const offset = frame.parent ? await tab.offset(frame) : whole ? { x: 0, y: 0 } : { x: view.x, y: view.y };
    const type = format?.type ?? 'image/png', kind = /^image\/(png|jpe?g|webp)$/.exec(type)?.[1] ?? fail('unsupported operation', `no pictures in ${type}`);
    try {
      const { data } = await tab.send('Page.captureScreenshot', {
        format: kind === 'jpg' ? 'jpeg' : kind, ...format?.quality !== undefined && kind !== 'png' && { quality: Math.round(format.quality * 100) },
        clip: { x: box.x + offset.x, y: box.y + offset.y, width: box.width, height: box.height, scale }, captureBeyondViewport: true,
      });
      return { data: kind === 'png' ? repack(data) : data };
    } catch (error) { return fail('unable to capture screen', error.message); }
  }
  async print({ context, ...params }) {
    const frame = this.bidi.frame(context), how = printing(params);
    // A margin that nobody asked for gives way to those that somebody did.
    for (const [side, other, whole] of [['Top', 'Bottom', 'Height'], ['Bottom', 'Top', 'Height'], ['Left', 'Right', 'Width'], ['Right', 'Left', 'Width']]) {
      const size = how[`paper${how.landscape ? { Height: 'Width', Width: 'Height' }[whole] : whole}`];
      if (isObject(params.margin) && params.margin[side.toLowerCase()] === undefined) how[`margin${side}`] = Math.max(0, Math.min(how[`margin${side}`], size - how[`margin${other}`] - LEAST));
    }
    try { return { data: (await frame.tab.send('Page.printToPDF', { ...how, ...frame.parent && { frameId: frame.id } })).data }; } catch (error) { throw error.gone ? error : unsupported(error.message); }
  }

  // ----------------------------------------------------------------- nodes
  async locate({ context, locator, maxNodeCount, serializationOptions, startNodes = [] }) {
    const frame = this.bidi.frame(context), { tab } = frame, realm = await this.bidi.script.aside(frame), roots = [];
    for (const node of startNodes) roots.push({ objectId: await this.bidi.script.object(realm, node) });
    const { type, value } = locator, options = depths({ ...serializationOptions, maxObjectDepth: null });
    const run = (functionDeclaration, args) => tab.send('Runtime.callFunctionOn', { functionDeclaration, executionContextId: realm.context, arguments: args, serializationOptions: options });
    let said;
    if (type === 'context' || type === 'accessibility') {
      const nodes = type === 'context' ? [await this.#owner(frame, value.context)] : await this.#accessible(tab, realm, value, roots);
      const objects = await Promise.all(nodes.map(backendNodeId => tab.send('DOM.resolveNode', { backendNodeId, executionContextId: realm.context })));
      // Text has a name as well, but only elements are looked for.
      said = await run('(most, ...nodes) => nodes.filter(node => node.nodeType === 1).slice(0, most ?? undefined)', [{ value: maxNodeCount ?? null }, ...objects.map(({ object: { objectId } }) => ({ objectId }))]);
    } else {
      if (type === 'innerText' && !value) fail('invalid selector', 'the text is empty');
      said = await run(LOCATE, [{ value: locator }, { value: maxNodeCount ?? null }, ...roots]);
    }
    const { result: { deepSerializedValue: deep }, exceptionDetails } = said;
    if (exceptionDetails) fail('unknown error', exceptionDetails.exception?.description ?? exceptionDetails.text);
    if (deep.type === 'string') fail(deep.value, `${type} ${JSON.stringify(value)}`);
    return { nodes: remote(deep).value };
  }
  async #owner(frame, id) {
    const child = this.bidi.frame(id);
    if (child.parent !== frame) throw invalid(`the context ${id} is not a child of ${frame.id}`);
    return (await frame.tab.send('DOM.getFrameOwner', { frameId: id })).backendNodeId;
  }
  async #accessible(tab, realm, { name, role }, roots) {
    if (name === undefined && role === undefined) fail('invalid selector', 'neither a name nor a role is given');
    if (!roots.length) {
      const { result } = await tab.send('Runtime.evaluate', { expression: 'document', contextId: realm.context });
      roots.push({ objectId: result.objectId });
    }
    const found = [];
    for (const { objectId } of roots) {
      const { nodes } = await tab.send('Accessibility.queryAXTree', { objectId, accessibleName: name, role });
      found.push(...nodes.map(node => node.backendDOMNodeId).filter(Boolean));
    }
    return [...new Set(found)];
  }
}

const context = { context: string }, wait = maybe(one('none', 'interactive', 'complete'), 'none');
const node = object({ sharedId: string, handle: maybe(string) });
const size = object({ width: unsigned, height: unsigned });
export default {
  'browsingContext.activate': { params: context, run: (bidi, params) => bidi.context.activate(params) },
  'browsingContext.captureScreenshot': {
    params: {
      ...context, origin: maybe(one('viewport', 'document'), 'viewport'),
      format: maybe(object({ type: string, quality: maybe(number(0, 1)) })),
      imageSize: maybe(object({ maxWidth: maybe(integer(1)), maxHeight: maybe(integer(1)) })),
      clip: maybe(variant('type', { box: { x: number(), y: number(), width: number(), height: number() }, element: { element: node } })),
    },
    run: (bidi, params) => bidi.context.picture(params),
  },
  'browsingContext.close': { params: { ...context, promptUnload: maybe(boolean, false) }, run: (bidi, params) => bidi.context.close(params) },
  'browsingContext.create': {
    params: { type: one('tab', 'window'), referenceContext: maybe(string), background: maybe(boolean, false), userContext: maybe(string) },
    run: (bidi, params) => bidi.context.create(params),
  },
  'browsingContext.getTree': { params: { maxDepth: maybe(unsigned), root: maybe(string) }, run: (bidi, params) => bidi.context.tree(params) },
  'browsingContext.handleUserPrompt': { params: { ...context, accept: maybe(boolean, true), userText: maybe(string) }, run: (bidi, params) => bidi.context.handle(params) },
  'browsingContext.locateNodes': {
    params: {
      ...context, maxNodeCount: maybe(integer(1)), serializationOptions: maybe(serialization, plainly), startNodes: maybe(list(node, 1)),
      locator: variant('type', {
        accessibility: { value: object({ name: maybe(string), role: maybe(string) }) }, context: { value: object({ context: string }) }, css: { value: string }, xpath: { value: string },
        innerText: { value: string, ignoreCase: maybe(boolean, false), matchType: maybe(one('full', 'partial'), 'full'), maxDepth: maybe(unsigned) },
      }),
    },
    run: (bidi, params) => bidi.context.locate(params),
  },
  'browsingContext.navigate': { params: { ...context, url: string, wait }, run: (bidi, params) => bidi.context.navigate(params) },
  'browsingContext.print': {
    params: { ...context, background: maybe(any), margin: maybe(any), orientation: maybe(any), page: maybe(any), pageRanges: maybe(any), scale: maybe(any), shrinkToFit: maybe(any) },
    run: (bidi, params) => bidi.context.print(params),
  },
  'browsingContext.reload': { params: { ...context, ignoreCache: maybe(boolean, false), wait }, run: (bidi, params) => bidi.context.reload(params) },
  'browsingContext.setViewport': {
    params: { context: maybe(string), userContexts: places.userContexts, viewport: maybe(nullable(size)), devicePixelRatio: maybe(nullable(number(Number.MIN_VALUE))) },
    run: (bidi, params) => bidi.context.setViewport(params),
  },
  'browsingContext.startScreencast': {
    params: {
      ...context, destinationFolder: maybe(string), mimeType: maybe(string), audio: maybe(boolean),
      video: maybe(object({ width: maybe(unsigned), height: maybe(unsigned), frameRate: maybe(unsigned) })),
    },
    run: (bidi, params) => bidi.context.record(params),
  },
  'browsingContext.stopScreencast': { params: { screencast: string }, run: (bidi, { screencast }) => fail('no such screencast', `no screencast ${screencast}`) },
  'browsingContext.traverseHistory': { params: { ...context, delta: integer() }, run: (bidi, params) => bidi.context.traverse(params) },
};
