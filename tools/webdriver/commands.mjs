// The commands of a session. Each is [method, path, options, run]: `prompts`
// false leaves an open prompt alone, `top` needs only the window and not the
// frame, and `none` neither. https://w3c.github.io/webdriver/#endpoints
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { crc32, deflateSync, inflateSync } from 'node:zlib';
import { InputState, Player } from './actions.mjs';
import { timeouts } from './capabilities.mjs';
import { CdpError } from './cdp.mjs';
import { WebDriverError, invalid } from './errors.mjs';
import { NULL_KEY, graphemes, isModifier, needsShift } from './keys.mjs';
import { SCREEN } from './session.mjs';

const ELEMENT = 'element-6066-11e4-a52e-4f735466cecf', SHADOW = 'shadow-6066-11e4-a52e-4f735466cecf';
const WINDOW = 'window-fcc6-11e5-b4f8-330a88ab9d7f', FRAME = 'frame-075b-4da1-b6ba-e579c2d3230a';
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const string = (value, name) => { if (typeof value !== 'string') throw invalid(`${name} is not a string`); return value; };
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const commands = [];
const command = (method, path, options, run) => commands.push({ method, path, options, run });
export default commands;

// ------------------------------------------------------------------ timeouts
command('GET', 'timeouts', { none: true }, session => ({ ...session.timeouts }));
command('POST', 'timeouts', { none: true }, (session, body) => { Object.assign(session.timeouts, timeouts(body, { lenient: true })); return null; });

// ---------------------------------------------------------------- navigation
const schemes = /^(https?|about|data|blob|file|ftp|javascript|wss?|view-source):/i;
command('POST', 'url', { top: true, prompts: 'late' }, async (session, body) => {
  const text = string(body.url, 'url');
  if (!URL.canParse(text) || !schemes.test(text)) throw invalid(`${text} is not an absolute URL`);
  const { tab } = session;
  await session.prompts();
  const { main } = tab;
  const { errorText, loaderId } = await tab.race(tab.send('Page.navigate', { url: text })) ?? {};
  session.switchFrame(null);
  if (errorText) {
    if (/CERT/.test(errorText)) throw new WebDriverError('insecure certificate', errorText);
    throw new WebDriverError('unknown error', `${text}: ${errorText}`);
  }
  if (loaderId) {
    // The first page takes the place of the empty one that a window begins with.
    if (tab.initial) await tab.until(() => tab.gone(main) || main.loader === loaderId || tab.dialog, session.timeouts.pageLoad) && await tab.send('Page.resetNavigationHistory');
    tab.initial = false;
    await tab.load(main, loaderId);
  }
  return null;
});
// The address of the window, though only while the current frame is there.
command('GET', 'url', {}, async session => (await session.tab.ask(session.tab.main, 'state'))?.url ?? null);
command('GET', 'title', { top: true }, async session => await session.tab.ask(session.tab.main, 'title') ?? null);
command('GET', 'source', {}, async session => await session.ask('source') ?? null);
// Goes along the history and waits for what that shows.
const travel = async (session, start) => {
  const { tab } = session, { main } = tab, { loads, within = 0, loader } = main;
  session.switchFrame(null);
  if (await tab.race(start(tab)) === false || tab.dialog) return null;
  const { pageLoad } = session.timeouts;
  const begun = await tab.until(() => tab.dialog || tab.gone(main) || (main.within ?? 0) > within || main.loader !== loader || main.loads > loads, pageLoad);
  if (!begun) throw new WebDriverError('timeout', `the page did not change in ${pageLoad} ms`);
  if ((main.within ?? 0) > within && main.loader === loader || tab.dialog) return null;
  const done = await tab.until(() => tab.dialog || tab.gone(main) || main.loader !== loader && tab.loaded(main), pageLoad);
  if (!done) throw new WebDriverError('timeout', `the page did not load in ${pageLoad} ms`);
  return null;
};
const along = step => session => travel(session, async tab => {
  const { currentIndex, entries } = await tab.send('Page.getNavigationHistory'), entry = entries[currentIndex + step];
  if (!entry) return false;
  await tab.send('Page.navigateToHistoryEntry', { entryId: entry.id });
});
command('POST', 'back', { top: true }, along(-1));
command('POST', 'forward', { top: true }, along(1));
command('POST', 'refresh', { top: true }, session => travel(session, tab => tab.send('Page.reload')));

// ------------------------------------------------------------------- windows
command('GET', 'window', { top: true, prompts: false }, session => session.tab.id);
command('GET', 'window/handles', { none: true }, session => [...session.tabs.keys()]);
command('POST', 'window', { none: true }, async (session, body) => {
  const tab = session.tabs.get(string(body.handle, 'handle'));
  if (!tab) throw new WebDriverError('no such window', `no window ${body.handle}`);
  await tab.ready;
  session.switchTab(tab);
  if (tab.state !== 'minimized') await session.cdp.send('Target.activateTarget', { targetId: tab.id });
  return null;
});
command('POST', 'window/new', { top: true }, async (session, body) => {
  if (body.type !== undefined && body.type !== null && typeof body.type !== 'string') throw invalid('type is not a string');
  const type = body.type === 'window' ? 'window' : 'tab';
  const tab = await session.open(type === 'window' ? { newWindow: true, background: true } : { background: true });
  return { handle: tab.id, type };
});
command('DELETE', 'window', { top: true }, async session => {
  const { tab } = session;
  tab.send('Page.close').catch(() => {});
  await tab.until(() => tab.closed, session.timeouts.pageLoad);
  const left = [...session.tabs.keys()];
  if (!left.length) session.end();
  return left;
});
const show = (tab, name) => tab.race(tab.run(tab.main, `function () { return this.${name}(); }`, [], { awaitPromise: true, userGesture: true }));
const rect = ({ rect: { x, y, width, height } }) => ({ x, y, width, height });
// A window is minimized, normal, maximized or fullscreen, and says so to its page.
const become = async (session, state, size) => {
  const { tab } = session;
  if (tab.state === 'fullscreen' && state !== 'fullscreen') await show(tab, 'windowed');
  if (tab.state === 'normal') tab.restored = { ...tab.rect };
  if ((tab.state === 'minimized') !== (state === 'minimized')) {
    const { windowId } = await tab.send('Browser.getWindowForTarget', { targetId: tab.id });
    await tab.send('Browser.setWindowBounds', { windowId, bounds: { windowState: state === 'minimized' ? 'minimized' : 'normal' } });
  }
  await session.resize(tab, size ?? tab.restored);
  tab.state = state;
};
command('GET', 'window/rect', { top: true }, session => rect(session.tab));
command('POST', 'window/rect', { top: true, prompts: 'late' }, async (session, body) => {
  const size = {};
  for (const name of ['width', 'height', 'x', 'y']) {
    const value = body[name];
    if (value === undefined || value === null) continue;
    const least = /^[xy]$/.test(name) ? -(2 ** 31) : 0;
    if (typeof value !== 'number' || !(value >= least && value <= 2 ** 31 - 1)) throw invalid(`${name} is not a number in its range`);
    size[name] = Math.trunc(value);
  }
  session.tab;
  await session.prompts();
  for (const name of ['width', 'height']) if (size[name] !== undefined) size[name] = Math.min(SCREEN[name], Math.max(100, size[name]));
  await become(session, 'normal');
  await session.resize(session.tab, size);
  return rect(session.tab);
});
command('POST', 'window/maximize', { top: true }, async session => { await become(session, 'maximized', { x: 0, y: 0, ...SCREEN }); return rect(session.tab); });
command('POST', 'window/minimize', { top: true }, async session => { await become(session, 'minimized'); return rect(session.tab); });
command('POST', 'window/fullscreen', { top: true }, async session => {
  await become(session, 'fullscreen', { x: 0, y: 0, ...SCREEN });
  await show(session.tab, 'fullscreen');
  return rect(session.tab);
});

// -------------------------------------------------------------------- frames
command('POST', 'frame', { top: true, prompts: 'late' }, async (session, body) => {
  const { id } = body;
  if (id === undefined) throw invalid('id is missing');
  if (id !== null && !(Number.isInteger(id) && id >= 0 && id <= 65535) && !(isObject(id) && ELEMENT in id)) throw invalid('id is not null, a frame number or an element');
  if (id === null) { session.tab; await session.prompts(); session.switchFrame(null); return null; }
  const { tab, frame } = session;
  await session.prompts();
  let next;
  if (typeof id === 'number') next = await tab.childAt(frame, id);
  else {
    const element = string(id[ELEMENT], 'the element');
    await session.ask('hold', { id: element });
    next = await tab.frameOf(await tab.object(frame, 'function (id) { return this.node(id); }', [{ value: element }]));
  }
  if (!next || next.parent !== frame) throw new WebDriverError('no such frame', 'there is no such frame');
  session.switchFrame(next);
  return null;
});
command('POST', 'frame/parent', { top: true }, session => { session.switchParent(); return null; });

// ------------------------------------------------------------------ elements
const STRATEGIES = ['css selector', 'link text', 'partial link text', 'tag name', 'xpath'];
const find = (from, all) => async (session, body, params) => {
  const { using, value } = body;
  if (!STRATEGIES.includes(using)) throw invalid('using is not a location strategy');
  string(value, 'value');
  session.frame;
  await session.prompts();
  const args = { using, value, ...from && { [from]: params.id } }, end = Date.now() + (session.timeouts.implicit ?? Infinity);
  for (;;) {
    const found = await session.ask('find', args);
    if (!found) return all ? [] : null;
    if (found.length) return all ? found : found[0];
    if (Date.now() >= end) break;
    await pause(Math.min(50, Math.max(1, end - Date.now())));
  }
  if (all) return [];
  throw new WebDriverError('no such element', `no element by ${using}: ${value}`);
};
for (const [path, from] of [['', null], ['element/:id/', 'element'], ['shadow/:id/', 'shadow']]) {
  command('POST', `${path}element`, { prompts: 'late' }, find(from, false));
  command('POST', `${path}elements`, { prompts: 'late' }, find(from, true));
}
const ask = (name, ...names) => async (session, body, params) => {
  const args = { id: params.id };
  for (const key of names) args[key] = params[key];
  return await session.ask(name, args) ?? null;
};
command('GET', 'element/active', {}, async session => await session.ask('active') ?? null);
command('GET', 'element/:id/shadow', {}, async (session, body, { id }) => {
  const open = await session.ask('shadow', { id });
  if (open) return open;
  const { tab, frame } = session, objectId = await tab.object(frame, 'function (id) { return this.node(id); }', [{ value: id }]);
  const { node } = await tab.send('DOM.describeNode', { objectId }), root = node.shadowRoots?.find(r => r.shadowRootType !== 'user-agent');
  if (!root) throw new WebDriverError('no such shadow root', 'the element has no shadow root');
  const { object } = await tab.send('DOM.resolveNode', { backendNodeId: root.backendNodeId, executionContextId: frame.context });
  return (await tab.run(frame, 'function (root) { return this.refer(root); }', [{ objectId: object.objectId }])).value;
});
command('GET', 'element/:id/selected', {}, ask('selected'));
command('GET', 'element/:id/attribute/:name', {}, ask('attribute', 'name'));
command('GET', 'element/:id/css/:name', {}, ask('css', 'name'));
command('GET', 'element/:id/text', {}, ask('text'));
command('GET', 'element/:id/name', {}, ask('name'));
command('GET', 'element/:id/rect', {}, ask('rect'));
command('GET', 'element/:id/enabled', {}, ask('enabled'));
command('GET', 'element/:id/displayed', {}, ask('displayed'));
command('POST', 'element/:id/clear', {}, ask('clear'));
command('GET', 'element/:id/property/:name', {}, async (session, body, { id, name }) => {
  session.known(id);
  const { tab, frame } = session;
  const result = await gone(session, tab.race(tab.run(frame, 'function (id, name) { return this.property(id, name); }', [{ value: id }, { value: name }])));
  return result ? outgoing(session, tab, tab.read(result.value) !== undefined ? result.value : { value: null }) : null;
});
// The accessibility tree's own words for an element.
const computed = pick => async (session, body, { id }) => {
  await session.ask('hold', { id });
  const { tab, frame } = session, objectId = await tab.object(frame, 'function (id) { return this.node(id); }', [{ value: id }]);
  const { nodes } = await tab.send('Accessibility.getPartialAXTree', { objectId, fetchRelatives: false });
  return pick(nodes[0]);
};
command('GET', 'element/:id/computedrole', {}, computed(node => node?.role?.value ?? 'none'));
command('GET', 'element/:id/computedlabel', {}, computed(node => node?.name?.value ?? ''));
const gone = async (session, promise) => {
  try { return await promise; } catch (error) {
    if (!(error instanceof CdpError) || !error.gone) throw error;
    session.frame;
    throw new WebDriverError('stale element reference', 'the document has gone');
  }
};

command('POST', 'element/:id/click', {}, async (session, body, { id }) => {
  const { tab, frame } = session, { main } = tab, before = new Map([...tab.frames.values()].map(f => [f, f.loads]));
  const at = await session.ask('clicking', { id });
  if (at) {
    const offset = await tab.offset(frame), place = { x: at.x + offset.x, y: at.y + offset.y, modifiers: 0 };
    // One tick: the page gets all three without a turn of its own between.
    await Promise.all([
      tab.act('Input.dispatchMouseEvent', { ...place, type: 'mouseMoved', button: 'none', buttons: 0 }),
      tab.act('Input.dispatchMouseEvent', { ...place, type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1 }),
      tab.act('Input.dispatchMouseEvent', { ...place, type: 'mouseReleased', button: 'left', buttons: 0, clickCount: 1 }),
    ]);
  }
  await tab.settle();
  // A navigation that the click began is waited for.
  for (const f of [frame, main]) if (!tab.gone(f) && f.loads > (before.get(f) ?? 0)) {
    const done = await tab.until(() => tab.dialog || tab.gone(f) || !f.loading || tab.loaded(f) && f.loader !== undefined && !f.loading, session.timeouts.pageLoad);
    if (!done) throw new WebDriverError('timeout', `the page did not load in ${session.timeouts.pageLoad} ms`);
  }
  return null;
});
command('POST', 'element/:id/value', { prompts: 'late' }, async (session, body, { id }) => {
  const text = string(body.text, 'text');
  session.frame;
  await session.prompts();
  const { tab, frame } = session;
  const how = await session.ask('typing', { id, text, strict: session.capabilities.strictFileInteractability });
  if (!how || how.done) return null;
  if (how.file) {
    const paths = text ? text.split('\n') : [];
    if (!paths.length) throw invalid('no files');
    if (paths.length > 1 && !how.multiple) throw invalid('the input takes one file');
    for (const path of paths) if (!isAbsolute(path) || !await access(path, constants.R_OK).then(() => true, () => false)) throw invalid(`no file at ${path}`);
    // A multiple input adds to the files that this session gave it.
    const had = how.multiple && how.files ? session.files.get(id) ?? [] : [];
    const files = had.length === how.files ? [...had, ...paths] : paths;
    const objectId = await tab.object(frame, 'function (id) { return this.node(id); }', [{ value: id }]);
    await tab.race(tab.send('DOM.setFileInputFiles', { files, objectId }));
    session.files.set(id, files);
    return null;
  }
  const state = new InputState(), player = new Player(session, state), source = { id: 'keys', type: 'key', pressed: new Set() };
  state.sources.set(source.id, source);
  const key = async (type, value) => { if (!tab.dialog && !tab.closed) await player[type]({ source, value }); };
  const releaseAll = async () => { for (const value of [...source.pressed]) await key('keyUp', value); };
  for (const value of graphemes(text)) {
    if (value === NULL_KEY) { await releaseAll(); continue; }
    if (isModifier(value)) { await key(source.pressed.has(value) ? 'keyUp' : 'keyDown', value); continue; }
    const held = [...source.pressed].some(v => v === '\uE008' || v === '\uE050'), shift = needsShift(value) !== held && needsShift(value);
    if (shift) await key('keyDown', '\uE008');
    await key('keyDown', value);
    await key('keyUp', value);
    if (shift) await key('keyUp', '\uE008');
  }
  await releaseAll();
  await tab.settle();
  return null;
});

// ------------------------------------------------------------------- scripts
const AsyncFunction = (async () => {}).constructor;
// Whether a script is the body of a function, or else of an async one. The
// driver only reads it, and never runs it.
const parse = script => {
  try { new Function(script); return false; } catch {}
  try { new AsyncFunction(script); return true; } catch (error) { throw new WebDriverError('javascript error', String(error)); }
};
// Checks the references among a script's arguments. Windows and frames
// become objects of the document, by their place in a list.
const incoming = async (session, tab, frame, value, objects, seen = 0) => {
  if (Array.isArray(value)) return Promise.all(value.map(v => incoming(session, tab, frame, v, objects)));
  if (!isObject(value)) return value;
  if (ELEMENT in value) { session.known(string(value[ELEMENT], 'an element')); return { [ELEMENT]: value[ELEMENT] }; }
  if (SHADOW in value) { session.known(string(value[SHADOW], 'a shadow root'), 'no such shadow root', 'detached shadow root'); return { [SHADOW]: value[SHADOW] }; }
  for (const [key, code] of [[WINDOW, 'no such window'], [FRAME, 'no such frame']]) if (key in value) {
    const id = string(value[key], 'a window'), target = key === FRAME ? tab.frames.get(id)?.parent && tab.frames.get(id) : session.tabs.get(id)?.main;
    if (!target) throw new WebDriverError(code, `unknown reference: ${id}`);
    const at = objects.length;
    objects.push(await windowObject(tab, frame, target));
    return { [key]: at };
  }
  const result = {};
  for (const [key, it] of Object.entries(value)) result[key] = await incoming(session, tab, frame, it, objects);
  return result;
};
// Another frame's window, as a frame of the same page sees it.
const windowObject = async (tab, frame, target) => {
  if (target.tab !== tab) throw new WebDriverError('javascript error', 'a window of another page cannot be an argument');
  const path = [];
  for (let f = target; f.parent; f = f.parent) {
    const count = await tab.ask(f.parent, 'frames');
    let index = -1;
    for (let i = 0; i < count && index < 0; i++) if (await tab.childAt(f.parent, i) === f) index = i;
    if (index < 0) throw new WebDriverError('no such frame', 'the frame has gone');
    path.unshift(index);
  }
  return tab.object(frame, 'function (path) { let w = window.top; for (const i of path) w = w[i]; return w; }', [{ value: path }]);
};
// Turns the windows that a script gave back into references to them.
const outgoing = async (session, tab, { value, windows = [] }) => {
  if (!windows.length) return value;
  const marks = [];
  for (const [index, { path, here }] of windows.entries()) {
    let owner = tab;
    if (!here) {
      const name = `webdriver ${randomUUID()}`;
      await tab.ask(session.frame, 'mark', { index, name });
      owner = null;
      for (const other of session.tabs.values()) if (other !== tab && await other.ask(other.main, 'marked', { name })) owner = other;
      await tab.ask(session.frame, 'unmark', { index, name });
      if (!owner) throw new WebDriverError('javascript error', 'the window is not one of the session');
    }
    let frame = owner.main;
    for (const at of path) { frame = frame && await owner.childAt(frame, at); }
    if (!frame) throw new WebDriverError('stale element reference', 'the frame has gone');
    marks.push(path.length ? { [FRAME]: frame.id } : { [WINDOW]: owner.id });
  }
  const replace = it => Array.isArray(it) ? it.map(replace) : !isObject(it) ? it : WINDOW in it ? marks[it[WINDOW]] : Object.fromEntries(Object.entries(it).map(([k, v]) => [k, replace(v)]));
  return replace(value);
};
const execute = asynchronous => async (session, body) => {
  const script = string(body.script, 'script');
  if (!Array.isArray(body.args)) throw invalid('args is not a list');
  const { tab, frame } = session;
  await session.prompts();
  const waits = parse(script), objects = [], args = await incoming(session, tab, frame, body.args, objects);
  const limit = session.timeouts.script;
  let timer;
  const late = new Promise((resolve, reject) => {
    if (limit !== null) timer = setTimeout(() => reject(new WebDriverError('script timeout', `the script did not finish in ${limit} ms`)), Math.min(limit, 2 ** 31 - 1));
  });
  late.catch(() => {});
  try {
    const result = await Promise.race([late, tab.race(tab.run(frame,
      `function (args, asynchronous, waits, ...windows) { return this.run(${waits ? 'async ' : ''}function () {\n${script}\n}, args, asynchronous, waits, ...windows); }`,
      [{ value: args }, { value: asynchronous }, { value: waits }, ...objects.map(objectId => ({ objectId }))], { awaitPromise: true, userGesture: false }))]);
    if (!result) return null;
    tab.read(result.value);
    return await outgoing(session, tab, result.value);
  } catch (error) {
    if (!(error instanceof CdpError) || !error.gone) throw error;
    // The document that would have answered has gone. Nothing else can.
    if (tab.gone(frame)) throw new WebDriverError('no such window', 'the frame or window closed during the script');
    if (!asynchronous) return null;
    return await late;
  } finally { clearTimeout(timer); }
};
command('POST', 'execute/sync', { prompts: 'late' }, execute(false));
command('POST', 'execute/async', { prompts: 'late' }, execute(true));

// ------------------------------------------------------------------- cookies
const SAME_SITE = ['None', 'Lax', 'Strict'];
const outCookie = c => ({
  name: c.name, value: c.value, path: c.path, domain: c.domain, secure: !!c.secure, httpOnly: !!c.httpOnly,
  ...c.expires > 0 && { expiry: Math.floor(c.expires) }, sameSite: SAME_SITE.includes(c.sameSite) ? c.sameSite : 'None',
});
const cookies = async session => {
  const { tab, frame } = session, { url } = await tab.ask(frame, 'state');
  return /^https?:/.test(url) ? (await tab.send('Network.getCookies', { urls: [url] })).cookies : [];
};
command('GET', 'cookie', {}, async session => (await cookies(session)).map(outCookie));
command('GET', 'cookie/:name', {}, async (session, body, { name }) => {
  const cookie = (await cookies(session)).find(c => c.name === name);
  if (!cookie) throw new WebDriverError('no such cookie', `no cookie named ${name}`);
  return outCookie(cookie);
});
command('POST', 'cookie', { prompts: 'late' }, async (session, body) => {
  const { cookie } = body;
  if (!isObject(cookie)) throw invalid('cookie is not an object');
  string(cookie.name, 'the name of the cookie');
  string(cookie.value, 'the value of the cookie');
  for (const key of ['path', 'domain']) if (cookie[key] !== undefined && cookie[key] !== null) string(cookie[key], `the ${key} of the cookie`);
  for (const key of ['secure', 'httpOnly']) if (cookie[key] !== undefined && cookie[key] !== null && typeof cookie[key] !== 'boolean') throw invalid(`${key} is not a boolean`);
  if (cookie.expiry !== undefined && cookie.expiry !== null && !(Number.isSafeInteger(cookie.expiry) && cookie.expiry >= 0)) throw invalid('expiry is not a safe integer');
  if (cookie.sameSite !== undefined && cookie.sameSite !== null && !SAME_SITE.includes(cookie.sameSite)) throw invalid('sameSite is not None, Lax or Strict');
  const { tab, frame } = session;
  await session.prompts();
  const { url } = await tab.ask(frame, 'state');
  if (!/^https?:/.test(url)) throw new WebDriverError('invalid cookie domain', `${url} has no cookies`);
  const { hostname } = new URL(url), domain = cookie.domain?.toLowerCase().replace(/^\./, '');
  if (domain && domain !== hostname && !(hostname.endsWith(`.${domain}`) && !/^[\d.]+$|:/.test(hostname))) throw new WebDriverError('invalid cookie domain', `${cookie.domain} is not a domain of ${hostname}`);
  const { success } = await tab.send('Network.setCookie', {
    url, name: cookie.name, value: cookie.value, path: cookie.path ?? '/', secure: cookie.secure ?? false, httpOnly: cookie.httpOnly ?? false,
    ...domain && !/^[\d.]+$|:/.test(domain) && { domain: cookie.domain }, ...cookie.expiry != null && { expires: cookie.expiry }, ...cookie.sameSite && { sameSite: cookie.sameSite },
  });
  if (!success) throw new WebDriverError('unable to set cookie', `the browser refused the cookie ${cookie.name}`);
  return null;
});
const removeCookies = async (session, list) => {
  for (const { name, domain, path } of list) await session.tab.send('Network.deleteCookies', { name, domain, path });
  return null;
};
command('DELETE', 'cookie', {}, async session => removeCookies(session, await cookies(session)));
command('DELETE', 'cookie/:name', {}, async (session, body, { name }) => removeCookies(session, (await cookies(session)).filter(c => c.name === name)));

// ------------------------------------------------------------------- actions
command('POST', 'actions', { prompts: 'late' }, async (session, body) => {
  const { input } = session.tab, ticks = input.read(body.actions);
  session.frame;
  await session.prompts();
  await new Player(session, input).play(ticks);
  return null;
});
command('DELETE', 'actions', {}, async session => {
  const { tab } = session;
  await new Player(session, tab.input).release();
  tab.input = new InputState();
  return null;
});

// ------------------------------------------------------------------- prompts
const prompt = session => {
  const { dialog } = session.tab;
  if (!dialog) throw new WebDriverError('no such alert', 'no prompt is open');
  return dialog;
};
command('POST', 'alert/accept', { top: true, prompts: false }, async session => { prompt(session); await session.answer(session.tab, true); return null; });
command('POST', 'alert/dismiss', { top: true, prompts: false }, async session => { prompt(session); await session.answer(session.tab, false); return null; });
command('GET', 'alert/text', { top: true, prompts: false }, session => prompt(session).message);
command('POST', 'alert/text', { top: true, prompts: false }, (session, body) => {
  const text = string(body.text, 'text'), dialog = prompt(session);
  if (dialog.type !== 'prompt') throw new WebDriverError(/^(alert|confirm)$/.test(dialog.type) ? 'element not interactable' : 'unsupported operation', `a ${dialog.type} takes no text`);
  dialog.text = text;
  return null;
});

// ------------------------------------------------------------------ pictures
// The browser packs the same pixels in several ways, and a client may tell
// two pictures apart by their bytes: pack each of them in one way.
const repack = data => {
  const png = Buffer.from(data, 'base64'), out = [png.subarray(0, 8)], pixels = [];
  const chunk = (type, body) => {
    const part = Buffer.alloc(12 + body.length);
    part.writeUInt32BE(body.length);
    part.write(type, 4, 'latin1');
    body.copy(part, 8);
    part.writeUInt32BE(crc32(part.subarray(4, 8 + body.length)), 8 + body.length);
    out.push(part);
  };
  for (let at = 8; at < png.length;) {
    const length = png.readUInt32BE(at), type = png.toString('latin1', at + 4, at + 8), body = png.subarray(at + 8, at + 8 + length);
    if (type === 'IDAT') pixels.push(body);
    else { if (type === 'IEND') chunk('IDAT', deflateSync(inflateSync(Buffer.concat(pixels)))); chunk(type, body); }
    at += 12 + length;
  }
  return Buffer.concat(out).toString('base64');
};
const picture = async (session, clip) => {
  try {
    const { data } = await session.tab.send('Page.captureScreenshot', { format: 'png', ...clip && { clip: { ...clip, scale: 1 } } });
    return repack(data);
  } catch (error) { throw new WebDriverError('unable to capture screen', error.message); }
};
command('GET', 'screenshot', { top: true }, session => picture(session));
command('GET', 'element/:id/screenshot', {}, async (session, body, { id }) => {
  const box = await session.ask('picture', { id }), { tab, frame } = session;
  if (!box) return null;
  if (!(box.width > 0 && box.height > 0)) throw new WebDriverError('unable to capture screen', 'the element has no size');
  const offset = await tab.offset(frame);
  return picture(session, { x: box.x + offset.x, y: box.y + offset.y, width: box.width, height: box.height });
});
const CM = 1 / 2.54;
const measure = (value, name, fallback, least = 0) => {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < least) throw invalid(`${name} is not a number in its range`);
  return value;
};
const pageRanges = list => list.map(range => {
  if (Number.isInteger(range) && range >= 0) return String(range);
  const m = typeof range === 'string' && /^\s*(\d*)\s*(-?)\s*(\d*)\s*$/.exec(range);
  if (!m || !m[1] && !m[3] || !m[2] && m[3] || m[1] && m[3] && Number(m[1]) > Number(m[3])) throw invalid(`${JSON.stringify(range)} is not a range of pages`);
  return `${m[1]}${m[2]}${m[3]}`;
}).join(',');
command('POST', 'print', { top: true, prompts: 'late' }, async (session, body) => {
  const { orientation = 'portrait', scale, background = false, page = {}, margin = {}, shrinkToFit = true, pageRanges: ranges = [] } = Object.fromEntries(Object.entries(body).filter(([, v]) => v !== null));
  if (!['portrait', 'landscape'].includes(orientation)) throw invalid('orientation is not portrait or landscape');
  if (scale !== undefined && !(typeof scale === 'number' && scale >= 0.1 && scale <= 2)) throw invalid('scale is not from 0.1 to 2');
  if (typeof background !== 'boolean') throw invalid('background is not a boolean');
  if (!isObject(page) || !isObject(margin)) throw invalid('page or margin is not an object');
  if (typeof shrinkToFit !== 'boolean') throw invalid('shrinkToFit is not a boolean');
  if (!Array.isArray(ranges)) throw invalid('pageRanges is not a list');
  const least = 2.54 / 72, near = 1e-9;
  const params = {
    landscape: orientation === 'landscape', scale: scale ?? 1, printBackground: background, preferCSSPageSize: !shrinkToFit && page.width === undefined && page.height === undefined,
    paperWidth: measure(page.width, 'the width', 21.59, least - near) * CM, paperHeight: measure(page.height, 'the height', 27.94, least - near) * CM,
    marginTop: measure(margin.top, 'the top margin', 1) * CM, marginBottom: measure(margin.bottom, 'the bottom margin', 1) * CM,
    marginLeft: measure(margin.left, 'the left margin', 1) * CM, marginRight: measure(margin.right, 'the right margin', 1) * CM,
    pageRanges: pageRanges(ranges),
  };
  const { tab } = session;
  await session.prompts();
  try { return (await tab.send('Page.printToPDF', params)).data; } catch (error) { throw new WebDriverError('unsupported operation', error.message); }
});

// --------------------------------------------------------------- permissions
command('POST', 'permissions', {}, async (session, body) => {
  const { descriptor, state } = body;
  if (!isObject(descriptor) || typeof descriptor.name !== 'string' || !['granted', 'denied', 'prompt'].includes(state)) throw invalid('not a permission and its state');
  const { tab, frame } = session, { url } = await tab.ask(frame, 'state'), { origin } = new URL(url);
  try { await tab.send('Browser.setPermission', { origin, permission: descriptor, setting: state }); } catch (error) { throw invalid(`the permission ${descriptor.name} cannot be set: ${error.message}`); }
  return null;
});
