// Focused regression tests for Window, Document, HTML element, and other
// HTML-exposed WebIDL bindings (Issue #508). Runs on Node host (KS_HOST=),
// native host (KS_HOST=out/ks-serve), or Chromium (COMPARE_CHROMIUM=...).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(
  process.env.KITESURF_TEST_DEPS ? process.env.KITESURF_TEST_DEPS + '/' : new URL('../examples/', import.meta.url)
)('playwright-core');

const native = process.env.KS_HOST;
const reference = process.env.COMPARE_CHROMIUM;

const server = createServer((req, res) => {
  if (req.url === '/worker.js') {
    res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
    res.end(`postMessage({
      hidden: ['Window', 'document', 'top', 'VisibilityStateEntry', 'NotRestoredReasonDetails', 'NotRestoredReasons', 'Worklet'].filter(k => k in self),
      locationOk: self.location instanceof WorkerLocation && self.location.href.endsWith('/worker.js'),
    });`);
    return;
  }
  if (req.url === '/csp') res.setHeader('Content-Security-Policy', "object-src 'none'");
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end('<!doctype html><html><head><title>IDL Test</title></head><body><div id="d"></div></body></html>');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}/`;

const host = reference ? null : spawn(
  native || process.execPath,
  [...(native ? [] : [fileURLToPath(new URL('../host/ks-serve.mjs', import.meta.url))]), '--port', '0'],
  { stdio: ['ignore', 'pipe', 'inherit'] }
);

let browser;
try {
  browser = reference
    ? await chromium.launch({ executablePath: reference })
    : await chromium.connectOverCDP(/ws:\S+/.exec(String((await once(host.stdout, 'data'))[0]))[0]);
  const context = reference ? await browser.newContext() : browser.contexts()[0];
  const page = await context.newPage();
  // A response policy reads Location.origin before parsing any markup.
  await page.goto(baseUrl + 'csp');
  assert.deepEqual(await page.evaluate(() => [document.title, location.origin]),
    ['IDL Test', new URL(baseUrl).origin], 'CSP response initializes Location and parses the document');
  await page.goto(baseUrl, { waitUntil: 'load' });

  // Group 1: Window & Document IDL bindings
  const group1 = await page.evaluate(() => {
    const isTE = fn => { try { fn(); return false; } catch (e) { return e instanceof TypeError; } };
    const issues = [];
    const check = (cond, msg) => { if (!cond) issues.push(msg); };

    // Window constructor & accessors
    check(isTE(() => new Window()), 'new Window() must throw TypeError');
    const ceDesc = Object.getOwnPropertyDescriptor(window, 'customElements');
    check(typeof ceDesc?.get === 'function' && ceDesc.set === undefined, 'window.customElements must be readonly getter');
    const oacDesc = Object.getOwnPropertyDescriptor(window, 'originAgentCluster');
    check(typeof oacDesc?.get === 'function' && oacDesc.set === undefined, 'window.originAgentCluster must be readonly getter');

    // Window operations: enumerable, length, receiver checks
    const winOps = [
      ['close', 0], ['stop', 0], ['focus', 0], ['blur', 0], ['open', 0],
      ['alert', 0], ['confirm', 0], ['prompt', 0], ['print', 0],
      ['postMessage', 1], ['captureEvents', 0], ['releaseEvents', 0],
    ];
    for (const [name, len] of winOps) {
      const d = Object.getOwnPropertyDescriptor(window, name);
      check(d?.enumerable === true, `window.${name} must be enumerable`);
      check(typeof d?.value === 'function' && d.value.length === len, `window.${name}.length must be ${len}, got ${d?.value?.length}`);
      check(isTE(() => d.value.call({})), `window.${name}.call({}) must throw TypeError`);
    }

    // [LegacyUnforgeable] own properties on window
    for (const name of ['window', 'document', 'location', 'top']) {
      const d = Object.getOwnPropertyDescriptor(window, name);
      check(d && d.configurable === false && d.enumerable === true, `window.${name} must be non-configurable & enumerable`);
      check(typeof d.get === 'function' && d.get.name === 'get ' + name, `window.${name} getter name must be 'get ${name}', got ${d?.get?.name}`);
    }
    const locSet = Object.getOwnPropertyDescriptor(window, 'location').set;
    check(typeof locSet === 'function' && locSet.name === 'set location', `window.location setter name must be 'set location'`);

    // Document prototype receiver checks
    const docAttrs = [
      'domain', 'referrer', 'cookie', 'lastModified', 'readyState', 'title', 'dir',
      'images', 'embeds', 'plugins', 'links', 'forms', 'scripts', 'currentScript',
      'defaultView', 'designMode', 'hidden', 'visibilityState',
    ];
    for (const attr of docAttrs) {
      const d = Object.getOwnPropertyDescriptor(Document.prototype, attr);
      check(isTE(() => d.get.call(Document.prototype)), `Document.prototype.${attr} getter on prototype must throw TypeError`);
      check(isTE(() => d.get.call({})), `Document.prototype.${attr} getter on {} must throw TypeError`);
    }
    for (const op of ['open', 'close', 'hasFocus', 'execCommand', 'queryCommandEnabled', 'queryCommandIndeterm', 'queryCommandState', 'queryCommandSupported', 'queryCommandValue']) {
      check(isTE(() => Document.prototype[op].call({})), `Document.prototype.${op}.call({}) must throw TypeError`);
    }
    // [LegacyLenientThis] Document.prototype.onreadystatechange
    check(Document.prototype.onreadystatechange === undefined, 'Document.prototype.onreadystatechange must be undefined');

    // Document own location getter receiver check & editing 0-arg TypeError (HTML and XML docs)
    const docs = [document, new Document()];
    for (const d of docs) {
      const ld = Object.getOwnPropertyDescriptor(d, 'location');
      check(ld && ld.configurable === false && isTE(() => ld.get.call({})), 'Document own location getter must reject {}');
      for (const op of ['execCommand', 'queryCommandEnabled', 'queryCommandIndeterm', 'queryCommandState', 'queryCommandSupported', 'queryCommandValue']) {
        check(isTE(() => d[op]()), `doc.${op}() with 0 args must throw TypeError`);
      }
    }
    return issues;
  });
  assert.deepEqual(group1, [], 'Group 1 (Window/Document): ' + group1.join('; '));

  // Group 2: HTML element IDL bindings + [[IsHTMLDDA]]
  const group2 = await page.evaluate(async () => {
    const isTE = fn => { try { fn(); return false; } catch (e) { return e instanceof TypeError; } };
    const issues = [];
    const check = (cond, msg) => { if (!cond) issues.push(msg); };

    // Warm both the ordinary call and a callback before document.all exists.
    function probe(x) {
      let branch = 0;
      if (x) branch = 1;
      return [typeof x, Boolean(x), !x, x == null, x == undefined, null == x, undefined == x,
        x != null, x != undefined, x === null, x === undefined, x ? 1 : 2,
        (x && 1) === x, (x || 2) === 2, (x ?? 2) === x, Object(x) === x, branch];
    }
    function types(rows) { return rows.map(row => typeof row.value); }
    function sum(rows) {
      let result = 0;
      for (let i = 0; i < rows.length; i++) {
        if (rows[i].flag) result += rows[i].value;
      }
      return result;
    }
    const warm = [{value: () => {}}, {value: () => {}}];
    for (let i = 0; i < 1000; i++) { probe(warm); types(warm); }
    const flip = [{get value() { flip[1].value = document.all; return 0; }}, {value: 1}];
    check(types(flip).join() === 'number,undefined', 'first access during a compiled map callback');
    const all = flip[1].value;
    check(document.all === all && all === document.all, 'document.all identity');
    check(typeof (() => {}) === 'function' && typeof new Proxy(all, {}) === 'function', 'ordinary callables unaffected');
    check(typeof __ks === 'undefined' && !('markHTMLDDA' in globalThis) && typeof $ === 'undefined', 'private prelude hooks');
    function cold(x) { if (x) return 1; return 2; }
    function field(o) { if (o.key) return 1; return 2; }
    check(cold(all) === 2 && field({key: all}) === 2, 'cold branches must treat document.all as false');
    const expected = ['undefined',false,true,true,true,true,true,false,false,false,false,2,true,true,true,true,0];
    for (let i = 0; i < 300; i++) {
      const result = probe(all);
      if (result.some((v, j) => v !== expected[j])) {
        issues.push(`compiled document.all conversion at ${i}: ${JSON.stringify(result)}`);
        break;
      }
    }
    check(sum(Array(2000).fill({flag: all, value: 1})) === 0, 'conditional sum');
    check(Object.getPrototypeOf(all) === HTMLAllCollection.prototype, 'HTMLAllCollection prototype');
    check(String(all) === '[object HTMLAllCollection]', 'HTMLAllCollection string');
    check(all.length > 0 && all(0) === document.documentElement && all('d') === document.getElementById('d'), 'document.all callable');
    check(isTE(() => HTMLAllCollection.prototype.item.call({})), 'HTMLAllCollection.item on {}');
    check(isTE(() => HTMLAllCollection.prototype.namedItem.call({}, 'd')), 'HTMLAllCollection.namedItem on {}');
    const duplicate = document.createElement('span');
    duplicate.id = 'd';
    document.body.appendChild(duplicate);
    const matches = all('d');
    check(matches.length === 2, 'named collection');
    duplicate.remove();
    check(matches.length === 1, 'named collection stays live');

    // HTMLElement attributes & methods
    const div = document.createElement('div');
    check(div.writingSuggestions === 'true', 'writingSuggestions default');
    div.writingSuggestions = 'false';
    check(div.writingSuggestions === 'false' && div.getAttribute('writingsuggestions') === 'false', 'writingSuggestions set false');
    check(div.autocorrect === true, 'autocorrect default true');
    div.autocorrect = false;
    check(div.autocorrect === false && div.getAttribute('autocorrect') === 'off', 'autocorrect set false');
    const form = document.createElement('form'), input = document.createElement('input');
    form.appendChild(input);
    form.writingSuggestions = 'false';
    form.autocorrect = false;
    check(input.writingSuggestions === 'false' && !input.autocorrect, 'inherited writing settings');
    input.autocorrect = true;
    check(input.autocorrect, 'control overrides form');
    input.type = 'password';
    check(!input.autocorrect, 'autocorrection disabled for passwords');
    check(HTMLElement.prototype.onmouseenter === undefined && HTMLElement.prototype.onmouseleave === undefined, 'HTMLElement lenient event handlers');
    check(HTMLElement.prototype.focus.length === 0, 'HTMLElement.focus.length === 0');
    check(isTE(() => Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'outerText').get.call({})), 'outerText getter brand');
    check(isTE(() => Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'contentEditable').set.call({}, 'bad')), 'contentEditable setter brand before SyntaxError');
    check(isTE(() => Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'dataset').get.call(HTMLElement.prototype)), 'HTMLElement.dataset brand');

    // HTMLImageElement.decode rejects promise on invalid receiver (does not throw sync)
    let syncThrew = false, rejectedTypeError = false;
    try {
      const p = HTMLImageElement.prototype.decode.call(null);
      try { await p; } catch (e) { rejectedTypeError = e instanceof TypeError; }
    } catch { syncThrew = true; }
    check(!syncThrew && rejectedTypeError, 'HTMLImageElement.decode.call(null) must return rejected Promise<TypeError>');

    const image = new Image();
    image.style.cssText = 'position:absolute;left:-3.75px;top:8.5px';
    document.body.appendChild(image);
    check(image.x === -4 && image.y === 9, 'integer image coordinates');
    image.remove();
    for (const axis of ['x', 'y']) {
      const get = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, axis).get;
      check(isTE(() => get.call(div)), 'image coordinate on a div');
    }

    // Element-specific receiver checks & missing attributes
    for (const [C, prop] of [
      [HTMLTitleElement, 'text'], [HTMLAnchorElement, 'text'],
      [HTMLImageElement, 'naturalWidth'], [HTMLImageElement, 'naturalHeight'], [HTMLImageElement, 'complete'], [HTMLImageElement, 'currentSrc'],
      [HTMLObjectElement, 'validity'], [HTMLVideoElement, 'videoWidth'], [HTMLVideoElement, 'videoHeight'],
      [HTMLTrackElement, 'readyState'], [HTMLTrackElement, 'track'],
      [HTMLTableElement, 'tBodies'], [HTMLTableElement, 'rows'],
      [HTMLTableSectionElement, 'rows'], [HTMLTableRowElement, 'cells'],
      [HTMLFormElement, 'elements'], [HTMLLabelElement, 'form'],
      [HTMLInputElement, 'files'], [HTMLInputElement, 'height'], [HTMLInputElement, 'width'], [HTMLInputElement, 'valueAsDate'], [HTMLInputElement, 'valueAsNumber'], [HTMLInputElement, 'validity'],
      [HTMLButtonElement, 'validity'], [HTMLSelectElement, 'type'], [HTMLSelectElement, 'options'], [HTMLSelectElement, 'selectedOptions'], [HTMLSelectElement, 'validity'],
      [HTMLDataListElement, 'options'], [HTMLOptionElement, 'form'], [HTMLOptionElement, 'index'],
      [HTMLTextAreaElement, 'type'], [HTMLTextAreaElement, 'validity'],
      [HTMLOutputElement, 'type'], [HTMLOutputElement, 'validity'],
      [HTMLFieldSetElement, 'type'], [HTMLFieldSetElement, 'elements'], [HTMLFieldSetElement, 'validity'],
      [HTMLDialogElement, 'returnValue'],
    ]) {
      const d = Object.getOwnPropertyDescriptor(C.prototype, prop);
      check(isTE(() => d.get.call(C.prototype)) && isTE(() => d.get.call({})), `${C.name}.${prop} getter brand`);
    }
    check(isTE(() => Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'size').set.call({}, 0)), 'HTMLInputElement.size setter brand before IndexSizeError');
    check(isTE(() => HTMLInputElement.prototype.stepUp.call({})), 'HTMLInputElement.stepUp brand');
    check(isTE(() => HTMLInputElement.prototype.stepDown.call({})), 'HTMLInputElement.stepDown brand');
    check(isTE(() => HTMLMediaElement.prototype.canPlayType.call(null, 'video/mp4')), 'HTMLMediaElement.canPlayType brand');
    check(isTE(() => HTMLIFrameElement.prototype.getSVGDocument.call({})), 'HTMLIFrameElement.getSVGDocument brand');
    check(isTE(() => HTMLTableElement.prototype.deleteCaption.call({})), 'HTMLTableElement.deleteCaption brand');
    check(isTE(() => HTMLTableElement.prototype.deleteTHead.call({})), 'HTMLTableElement.deleteTHead brand');
    check(isTE(() => HTMLTableElement.prototype.deleteTFoot.call({})), 'HTMLTableElement.deleteTFoot brand');

    // HTMLMapElement.areas
    const map = document.createElement('map');
    const area = document.createElement('area');
    map.appendChild(area);
    check(map.areas instanceof HTMLCollection && map.areas.length === 1 && map.areas[0] === area, 'HTMLMapElement.areas live collection');

    // Arity & required args
    check(HTMLFormElement.prototype.requestSubmit.length === 0, 'HTMLFormElement.requestSubmit.length === 0');
    const sel = document.createElement('select');
    check(HTMLSelectElement.prototype.remove.length === 0, 'HTMLSelectElement.remove.length === 0');
    check(isTE(() => sel.item()) && isTE(() => sel.namedItem()), 'HTMLSelectElement.item/namedItem require 1 arg');
    check(HTMLSlotElement.prototype.assignedNodes.length === 0 && HTMLSlotElement.prototype.assignedElements.length === 0, 'HTMLSlotElement arities');
    check(HTMLCanvasElement.prototype.getContext.length === 1 && HTMLCanvasElement.prototype.toDataURL.length === 0 && HTMLCanvasElement.prototype.toBlob.length === 1, 'HTMLCanvasElement arities');

    check(isTE(() => HTMLCanvasElement.prototype.getContext.call(div, '2d')), 'canvas rejects a div');
    for (const [C, key] of [[HTMLFrameElement, 'contentWindow'], [HTMLFrameElement, 'contentDocument']]) {
      check(isTE(() => Object.getOwnPropertyDescriptor(C.prototype, key).get.call(div)), C.name + '.' + key + ' rejects a div');
    }

    for (const [C, key] of [[HTMLInputElement, 'size'], [HTMLSelectElement, 'size'],
      [HTMLTextAreaElement, 'rows'], [HTMLTextAreaElement, 'cols']]) {
      const d = Object.getOwnPropertyDescriptor(C.prototype, key);
      check(isTE(() => d.get.call(div)), C.name + '.' + key + ' rejects a div');
      check(isTE(() => d.set.call(div, { valueOf() { throw new Error('converted'); } })),
        C.name + '.' + key + ' checks receiver before conversion');
    }
    sel.size = -1;
    check(sel.size === 0 && sel.getAttribute('size') === '0', 'select size overflow');
    sel.setAttribute('size', '  +3px');
    check(sel.size === 3, 'select size integer prefix');

    // HTMLMarqueeElement
    const mq = document.createElement('marquee');
    check(mq.loop === -1, 'marquee.loop default -1');
    mq.loop = 3;
    check(mq.loop === 3 && mq.getAttribute('loop') === '3', 'marquee.loop set 3');
    let idxErr = false;
    try { mq.loop = 0; } catch (e) { idxErr = e.name === 'IndexSizeError'; }
    check(idxErr, 'marquee.loop = 0 throws IndexSizeError');
    check(isTE(() => HTMLMarqueeElement.prototype.start.call(null)) && isTE(() => HTMLMarqueeElement.prototype.stop.call(null)), 'HTMLMarqueeElement.start/stop brand');

    // HTMLFrameSetElement window event handlers
    const fs = document.createElement('frameset');
    for (const ev of ['onafterprint', 'onbeforeprint', 'onbeforeunload', 'onhashchange', 'onlanguagechange', 'onmessage', 'onmessageerror', 'onoffline', 'ononline', 'onpagehide', 'onpageshow', 'onpopstate', 'onrejectionhandled', 'onstorage', 'onunhandledrejection', 'onunload']) {
      check(ev in HTMLFrameSetElement.prototype && fs[ev] === null, `HTMLFrameSetElement.${ev}`);
    }
    return issues;
  });
  assert.deepEqual(group2, [], 'Group 2 (HTML elements): ' + group2.join('; '));

  const session = await context.newCDPSession(page);
  await page.evaluate(() => { window.savedAll = document.all; });
  await session.send('HeapProfiler.collectGarbage');
  assert.equal(await page.evaluate(() => {
    const all = window.savedAll;
    delete window.savedAll;
    return all === document.all && typeof all === 'undefined' && !all && all == null && (all ?? 2) === all;
  }), true, 'collection retained through GC');
  await session.detach();

  // Group 3: Other HTML-exposed interfaces
  const group3 = await page.evaluate(async () => {
    const isTE = fn => { try { fn(); return false; } catch (e) { return e instanceof TypeError; } };
    const issues = [];
    const check = (cond, msg) => { if (!cond) issues.push(msg); };

    // Non-constructible interface objects
    for (const C of [DOMStringMap, ValidityState, DataTransferItemList, DataTransferItem, Location, History, Storage, VisibilityStateEntry, NotRestoredReasonDetails, NotRestoredReasons, BeforeUnloadEvent]) {
      check(isTE(() => new C()), `new ${C.name}() must throw TypeError`);
      check(C.length === 0, `${C.name}.length must be 0, got ${C.length}`);
    }
    check(FormDataEvent.length === 2, 'FormDataEvent.length must be 2');
    check(document.createEvent('BeforeUnloadEvent') instanceof BeforeUnloadEvent, 'createEvent BeforeUnloadEvent');

    // Secure-context Worklet (127.0.0.1 is a secure context)
    check(typeof Worklet === 'function' && isTE(() => new Worklet()) && Worklet.prototype.addModule.length === 1, 'Worklet interface');
    let wReject = false;
    try { await Worklet.prototype.addModule.call({}, 'x.js'); } catch (e) { wReject = e instanceof TypeError; }
    check(wReject, 'Worklet.addModule rejects TypeError on invalid receiver');

    // VisibilityStateEntry, NotRestoredReasonDetails, NotRestoredReasons
    check(Object.getPrototypeOf(VisibilityStateEntry.prototype) === PerformanceEntry.prototype, 'VisibilityStateEntry inherits PerformanceEntry');
    for (const k of ['name', 'entryType', 'startTime', 'duration']) {
      const d = Object.getOwnPropertyDescriptor(VisibilityStateEntry.prototype, k);
      check(d && isTE(() => d.get.call({})), `VisibilityStateEntry.${k}`);
    }
    check(isTE(() => Object.getOwnPropertyDescriptor(NotRestoredReasonDetails.prototype, 'reason').get.call({})), 'NotRestoredReasonDetails.reason');
    check(isTE(() => NotRestoredReasonDetails.prototype.toJSON.call({})), 'NotRestoredReasonDetails.toJSON');
    for (const k of ['src', 'id', 'name', 'url', 'reasons', 'children']) {
      check(isTE(() => Object.getOwnPropertyDescriptor(NotRestoredReasons.prototype, k).get.call({})), `NotRestoredReasons.${k}`);
    }
    check(isTE(() => NotRestoredReasons.prototype.toJSON.call({})), 'NotRestoredReasons.toJSON');

    const visibility = performance.getEntriesByType('visibility-state')[0];
    check(visibility instanceof VisibilityStateEntry && visibility.name === document.visibilityState &&
      visibility.duration === 0 && visibility.startTime === 0, 'initial visibility entry');
    const observer = new PerformanceObserver(() => {});
    observer.observe({type: 'visibility-state', buffered: true});
    check(observer.takeRecords()[0] === visibility, 'buffered visibility entry');
    observer.disconnect();

    // DOMStringList, TextTrack*, CustomElementRegistry, CanvasRenderingContext2D
    check(isTE(() => location.ancestorOrigins.item()) && isTE(() => location.ancestorOrigins.contains()), 'DOMStringList required args');
    const v = document.createElement('video');
    check(isTE(() => v.textTracks.getTrackById()), 'TextTrackList.getTrackById required arg');
    check(isTE(() => v.addTextTrack('subtitles').cues.getCueById()), 'TextTrackCueList.getCueById required arg');
    check(isTE(() => Object.getOwnPropertyDescriptor(TextTrack.prototype, 'mode').set.call({}, 'showing')), 'TextTrack.mode setter brand');
    check(CanvasRenderingContext2D.prototype.drawFocusIfNeeded.length === 1, 'drawFocusIfNeeded.length === 1');
    check(CustomElementRegistry.prototype.define.length === 2, 'CustomElementRegistry.define.length === 2');
    check(isTE(() => CustomElementRegistry.prototype.upgrade.call(null, document)), 'CustomElementRegistry.upgrade brand');
    check(isTE(() => CustomElementRegistry.prototype.initialize.call(null, document)), 'CustomElementRegistry.initialize brand');

    // DataTransfer*
    for (const k of ['dropEffect', 'effectAllowed', 'items']) {
      check(Object.hasOwn(DataTransfer.prototype, k), `DataTransfer.prototype.${k}`);
    }
    check(DataTransfer.prototype.setDragImage.length === 3 && DataTransfer.prototype.clearData.length === 0, 'DataTransfer arities');
    check(DataTransferItemList.prototype.add.length === 1, 'DataTransferItemList.add.length === 1');
    check(Object.hasOwn(DataTransferItem.prototype, 'kind') && Object.hasOwn(DataTransferItem.prototype, 'type'), 'DataTransferItem proto attrs');
    check(isTE(() => DataTransferItem.prototype.getAsString.call({}, () => {})) && isTE(() => DataTransferItem.prototype.getAsFile.call({})), 'DataTransferItem brand');

    // Location own descriptors & brand checks
    for (const k of ['href', 'origin', 'protocol', 'host', 'hostname', 'port', 'pathname', 'search', 'hash', 'ancestorOrigins']) {
      const d = Object.getOwnPropertyDescriptor(window.location, k);
      check(d && d.get.name === 'get ' + k && isTE(() => d.get.call({})), `location.${k} getter`);
    }
    check(Object.getOwnPropertyDescriptor(window.location, 'origin').set === undefined, 'location.origin readonly');
    check(isTE(() => window.location.assign.call(null, '/')) && isTE(() => window.location.assign()), 'location.assign brand & arg');
    check(isTE(() => window.location.replace.call(null, '/')) && isTE(() => window.location.replace()), 'location.replace brand & arg');
    check(isTE(() => window.location.reload.call(null)), 'location.reload brand');

    // History
    for (const k of ['length', 'scrollRestoration', 'state']) {
      check(isTE(() => Object.getOwnPropertyDescriptor(History.prototype, k).get.call(History.prototype)), `History.${k} brand`);
    }
    check(isTE(() => History.prototype.go.call(null)), 'History.go brand');
    check(History.prototype.pushState.length === 2 && History.prototype.replaceState.length === 2, 'History pushState/replaceState length');
    check(isTE(() => history.pushState()) && isTE(() => history.replaceState()), 'History pushState/replaceState 0-arg TypeError');

    // Navigation*
    for (const k of ['currentEntry', 'transition', 'activation', 'canGoBack', 'canGoForward']) {
      check(isTE(() => Object.getOwnPropertyDescriptor(Navigation.prototype, k).get.call(Navigation.prototype)), `Navigation.${k} brand`);
    }
    check(isTE(() => Navigation.prototype.entries.call(null)), 'Navigation.entries brand');
    check(Navigation.prototype.navigate.length === 1 && Navigation.prototype.reload.length === 0 && Navigation.prototype.traverseTo.length === 1 && Navigation.prototype.back.length === 0 && Navigation.prototype.forward.length === 0, 'Navigation arities');
    check(isTE(() => Object.getOwnPropertyDescriptor(NavigationHistoryEntry.prototype, 'index').get.call(NavigationHistoryEntry.prototype)), 'NavigationHistoryEntry.index brand');
    for (const k of ['committed', 'finished']) {
      let rejected = false;
      try { await Object.getOwnPropertyDescriptor(NavigationTransition.prototype, k).get.call(NavigationTransition.prototype); } catch (e) { rejected = e instanceof TypeError; }
      check(rejected, `NavigationTransition.${k} rejects TypeError on prototype`);
    }
    check(NavigateEvent.prototype.intercept.length === 0, 'NavigateEvent.intercept.length === 0');
    check(NavigationPrecommitController.prototype.redirect.length === 1 && isTE(() => NavigationPrecommitController.prototype.addHandler.call({}, () => {})), 'NavigationPrecommitController');

    // XMLSerializer, Navigator, SharedWorker, Storage, External
    check(isTE(() => XMLSerializer.prototype.serializeToString.call(null, document)), 'XMLSerializer brand');
    for (const k of ['appCodeName', 'appName', 'appVersion', 'platform', 'product', 'userAgent', 'language', 'onLine', 'cookieEnabled', 'hardwareConcurrency']) {
      check(isTE(() => Object.getOwnPropertyDescriptor(Navigator.prototype, k).get.call(Navigator.prototype)), `Navigator.${k} brand`);
    }
    check(isTE(() => Navigator.prototype.javaEnabled.call(null)), 'Navigator.javaEnabled brand');
    check(Navigator.prototype.registerProtocolHandler.length === 2 && Navigator.prototype.unregisterProtocolHandler.length === 2, 'Navigator protocol handler arities');
    check(isTE(() => navigator.registerProtocolHandler()) && isTE(() => navigator.unregisterProtocolHandler()), 'Navigator protocol handler 0-arg TypeError');
    check(SharedWorker.length === 1 && isTE(() => Object.getOwnPropertyDescriptor(SharedWorker.prototype, 'port').get.call(SharedWorker.prototype)), 'SharedWorker');
    for (const st of [localStorage, sessionStorage]) {
      check(isTE(() => st.key()) && isTE(() => st.getItem()) && isTE(() => st.setItem()) && isTE(() => st.removeItem()), 'Storage required args');
    }
    check(isTE(() => External.prototype.AddSearchProvider.call(null)) && isTE(() => External.prototype.IsSearchProviderInstalled.call(null)), 'External brand');

    // SVGElement, MathMLElement, ShadowRoot, Element
    for (const C of [SVGElement, MathMLElement]) {
      check(C.prototype.onmouseenter === undefined && C.prototype.onmouseleave === undefined, `${C.name} lenient handlers`);
      check(isTE(() => Object.getOwnPropertyDescriptor(C.prototype, 'dataset').get.call(C.prototype)), `${C.name}.dataset brand`);
      check(Object.hasOwn(C.prototype, 'autofocus') && C.prototype.focus.length === 0, `${C.name} autofocus & focus.length`);
    }
    check(ShadowRoot.prototype.getHTML.length === 0 && isTE(() => Object.getOwnPropertyDescriptor(ShadowRoot.prototype, 'activeElement').get.call(ShadowRoot.prototype)), 'ShadowRoot');
    check(Element.prototype.getHTML.length === 0 && isTE(() => Element.prototype.insertAdjacentHTML.call(null, 'foo', 'bar')), 'Element');

    return issues;
  });
  assert.deepEqual(group3, [], 'Group 3 (other HTML-exposed): ' + group3.join('; '));

  // Worker scope & cross-realm iframe checks
  const workerAndFrame = await page.evaluate(async () => {
    const issues = [];
    const check = (cond, msg) => { if (!cond) issues.push(msg); };
    const w = await new Promise((resolve, reject) => {
      const worker = new Worker('/worker.js');
      worker.onmessage = e => { worker.terminate(); resolve(e.data); };
      worker.onerror = e => reject(new Error(e.message || 'worker error'));
    });
    check(w.hidden.length === 0, 'Worker must not expose Window-only globals: ' + w.hidden.join(','));
    check(w.locationOk === true, 'Worker location must remain WorkerLocation');

    // Same-origin iframe: unforgeable properties & cross-realm element receiver checks
    const ifr = document.createElement('iframe');
    document.body.appendChild(ifr);
    const iw = ifr.contentWindow, idoc = ifr.contentDocument;
    for (const k of ['window', 'document', 'location', 'top']) {
      const d = Object.getOwnPropertyDescriptor(iw, k);
      check(d && d.configurable === false && d.enumerable === true, `iframe.${k} must be non-configurable`);
    }
    check(iw.top === window, 'iframe.top must equal parent window');
    const iInput = idoc.createElement('input');
    check(Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'files').get.call(iInput) === null, 'cross-realm HTMLInputElement.files');
    check(Object.getOwnPropertyDescriptor(Document.prototype, 'readyState').get.call(idoc) === 'complete', 'cross-realm Document.readyState');
    iw.sessionStorage.setItem('crossFrameKey', 'ok');
    check(sessionStorage.getItem('crossFrameKey') === 'ok', 'cross-frame sessionStorage.setItem');
    const descriptor = Object.getOwnPropertyDescriptor;
    const throwsType = fn => { try { fn(); } catch (e) { return e.name === 'TypeError'; } return false; };
    check(ifr.getSVGDocument() === null, 'HTML frame is not an SVG document');
    for (const [from, to] of [[window, iw], [iw, window]]) {
      const d = to.document;
      for (const key of ['window', 'document', 'location', 'top', 'customElements']) {
        check(descriptor(from, key).get.call(to) === to[key], 'borrowed window.' + key);
        if (key !== 'customElements') check(!Reflect.deleteProperty(to, key), 'cannot delete window.' + key);
      }
      for (const key of ['URL', 'defaultView', 'referrer', 'readyState', 'all']) {
        check(descriptor(from.Document.prototype, key).get.call(d) === d[key], 'borrowed document.' + key);
      }
      check(typeof d.all === 'undefined' && !d.all && d.all == null && (d.all ?? 2) === d.all, 'realm document.all');
      check(descriptor(from.document, 'location').get.call(d) === to.location, 'borrowed document.location');
      check(descriptor(from.location, 'href').get.call(to.location) === to.location.href, 'borrowed location.href');
      check(descriptor(from.Navigator.prototype, 'language').get.call(to.navigator) === to.navigator.language, 'borrowed navigator');
      check(descriptor(from.Navigation.prototype, 'currentEntry').get.call(to.navigation) === to.navigation.currentEntry, 'borrowed navigation');
      check(from.XMLSerializer.prototype.serializeToString.call(new to.XMLSerializer(), d.body).includes('body'), 'borrowed serializer');
      check(from.External.prototype.AddSearchProvider.call(to.external) === undefined, 'borrowed external');
      check(from.DOMStringList.prototype.item.call(to.location.ancestorOrigins, 0) === to.location.ancestorOrigins.item(0), 'borrowed DOMStringList');
      const transfer = new to.DataTransfer();
      from.DataTransfer.prototype.setData.call(transfer, 'text/plain', 'ok');
      check(transfer.getData('text/plain') === 'ok', 'borrowed DataTransfer');
      const video = d.createElement('video'), track = video.addTextTrack('subtitles');
      check(from.TextTrackList.prototype.getTrackById.call(video.textTracks, 'missing') === null, 'borrowed TextTrackList');
      check(throwsType(() => from.TextTrackList.prototype.getTrackById.call(track.cues, 'a')), 'wrong track list');
      const entry = to.performance.getEntriesByType('visibility-state')[0];
      check(descriptor(from.VisibilityStateEntry.prototype, 'name').get.call(entry) === d.visibilityState, 'borrowed visibility');
      for (const kind of ['localStorage', 'sessionStorage']) {
        const proto = from.Storage.prototype, store = to[kind];
        proto.setItem.call(store, '_m', 'value');
        check(store._m === 'value' && proto.getItem.call(store, '_m') === 'value', 'storage keys and borrowed methods');
        check(throwsType(() => proto.getItem.call(Object.create(store), '_m')), 'inherited Storage receiver');
        check(throwsType(() => proto.getItem.call(new Proxy(store, {}), '_m')), 'wrapped Storage receiver');
        proto.removeItem.call(store, '_m');
      }
      const callback = () => {};
      for (const [C, target, key] of [[from.Document, d, 'onreadystatechange'],
        [from.HTMLElement, d.body, 'onmouseenter'], [from.HTMLElement, d.body, 'onmouseleave']]) {
        const handler = descriptor(C.prototype, key);
        handler.set.call(target, callback);
        check(handler.get.call(target) === callback && target[key] === callback, 'borrowed ' + key);
        const invalid = d === target ? d.body : d;
        handler.set.call(invalid, callback);
        check(handler.get.call(invalid) === undefined, 'lenient ' + key);
        handler.set.call(target, null);
      }
    }
    for (const wrong of [1, {}, document, Object.create(window), new Proxy(window, {})]) {
      check(throwsType(() => descriptor(window, 'document').get.call(wrong)), 'wrong receiver of window.document');
    }
    check(descriptor(window, 'document').get.call(undefined) === document, 'window.document without a receiver');

    // What a page does to the methods these members are built with doesn't reach them.
    const read = () => [window.document === document, document.readyState, document.hasFocus(), location.href, history.length, customElements === window.customElements, document.createElement('p').localName].join();
    const before = read(), methods = [[Function.prototype, 'call'], [Function.prototype, 'apply'], [Reflect, 'apply'], [WeakMap.prototype, 'get'], [Map.prototype, 'get']];
    const originals = methods.map(([o, k]) => o[k]);
    let after;
    for (const [o, k] of methods) o[k] = () => { throw new Error('replaced ' + k); };
    try { after = read(); } catch (e) { after = e.message; }
    methods.forEach(([o, k], i) => { o[k] = originals[i]; });
    check(after === before, 'members use what the page replaced: ' + after);
    // Exercise the common receiver first, then change the state or receiver
    // without replacing the compiled function.
    const readState = (d, l) => [d.readyState, l.href];
    for (let i = 0; i < 1000; i++) readState(document, location);
    const inert = document.implementation.createHTMLDocument('');
    const oldURL = location.href;
    history.replaceState(null, '', '#live-href');
    const [ready, href] = readState(document, location);
    check(ready === 'complete' && href === oldURL.split('#')[0] + '#live-href', 'local getters read live state');
    check(readState(inert, iw.location).join() === 'complete,' + iw.location.href, 'inert and frame receivers');
    history.replaceState(null, '', oldURL);
    const focusWindow = window.focus;
    const extra = { toString() { throw new Error('focus coerced its argument'); } };
    for (let i = 0; i < 1000; i++) focusWindow(extra);
    check(focusWindow.call(iw, extra) === undefined && idoc.hasFocus(), 'focus borrowed by frame');
    check(iw.focus.call(window) === undefined && !idoc.hasFocus(), 'focus borrowed by parent');
    check(focusWindow.call(null) === undefined && focusWindow.call(undefined) === undefined, 'bare focus');
    check(throwsType(() => focusWindow.call(document)) && throwsType(() => new focusWindow()), 'invalid focus receiver or constructor');
    History.prototype.replaceState.call(iw.history, 77, '');
    check(descriptor(History.prototype, 'state').get.call(iw.history) === 77 && history.state === null, 'borrowed history receiver');
    Document.prototype.open.call(idoc);
    check(readState(idoc, iw.location)[0] === 'loading' && document.readyState === 'complete', 'reopened frame state');
    check(descriptor(Document.prototype, 'readyState').get.call(idoc) === 'loading', 'borrowed live frame state');
    Document.prototype.write.call(idoc, '<!doctype html><title>reopened</title><p>child</p>');
    Document.prototype.close.call(idoc);
    check(idoc === iw.document && idoc.title === 'reopened' && document.title === 'IDL Test', 'document.open receiver');
    for (const key of ['window', 'document', 'location', 'top']) {
      check(!descriptor(iw, key).configurable, 'locked after document.open ' + key);
    }
    await new Promise(resolve => { ifr.onload = resolve; ifr.src = '/navigated'; });
    const next = ifr.contentWindow;
    check(next.document === ifr.contentDocument && next.document.title === 'IDL Test', 'navigated frame');
    for (const key of ['window', 'document', 'location', 'top']) {
      check(!descriptor(next, key).configurable, 'locked after navigation ' + key);
    }
    ifr.remove();

    // A javascript: result replaces the initial document in the same window.
    const scripted = document.createElement('iframe');
    scripted.src = "javascript:'<title>replacement</title>'";
    const loaded = new Promise(resolve => { scripted.onload = resolve; });
    document.body.appendChild(scripted);
    const initial = scripted.contentDocument;
    await loaded;
    const replacement = scripted.contentDocument;
    check(initial !== replacement && replacement.title === 'replacement', 'script URL replaced the document');
    check(descriptor(Document.prototype, 'defaultView').get.call(replacement) === scripted.contentWindow,
      'borrowed getter uses the replacement document realm');
    check(!descriptor(scripted.contentWindow, 'document').configurable, 'locked after script URL');
    scripted.remove();
    return issues;
  });
  assert.deepEqual(workerAndFrame, [], 'Worker/iframe checks: ' + workerAndFrame.join('; '));

  // The engine answers `document` and createElement itself in compiled code. A
  // member of another window still has to run there, in frames of this window,
  // in a window whose frame is gone, and not at all in one of another origin.
  const borrowed = await page.evaluate(async other => {
    const issues = [];
    const check = (cond, msg) => { if (!cond) issues.push(msg); };
    const get = (w, k) => Object.getOwnPropertyDescriptor(w, k).get;
    const refused = f => { try { f(); } catch { return true; } return false; };
    const hot = f => { let all = true; for (let i = 0; i < 3000; i++) all = f() && all; return all; };
    const frame = async set => {
      const f = document.createElement('iframe');
      set(f);
      await new Promise(resolve => { f.onload = resolve; document.body.append(f); });
      return f;
    };
    const same = await frame(f => { f.src = '/inner'; }), w = same.contentWindow, d = w.document;
    const mine = new Function('return document'), theirs = w.eval('(() => document)'), make = w.eval(`(() => document.createElement('p'))`);
    const borrow = when => {
      for (const [from, to] of [[window, w], [w, window]]) {
        for (const key of ['window', 'document', 'navigator', 'history', 'location', 'customElements']) {
          const g = get(from, key);
          check(hot(() => g.call(to) === to[key]), `${when}: borrowed ${key}`);
        }
      }
      check(hot(() => mine() === document && theirs() === d && mine() !== theirs()), `${when}: document of each window`);
      check(hot(() => make().ownerDocument === d && make() instanceof w.HTMLElement), `${when}: element of the frame`);
      const create = document.createElement;
      check(hot(() => { const e = create.call(d, 'p'); return e.ownerDocument === d && e instanceof w.HTMLElement; }), `${when}: borrowed createElement`);
      check(hot(() => create.call(document, 'p').ownerDocument === document), `${when}: own createElement`);
    };
    borrow('in a frame');
    for (const key of ['window', 'document']) {
      check(refused(() => Object.defineProperty(w, key, { get: () => 1 })) && !Reflect.deleteProperty(w, key) && !Reflect.set(w, key, 1) && w.document === d, 'replaced ' + key);
    }
    same.remove();
    borrow('in a removed frame');

    // A document that takes the place of the first one of a window.
    const again = document.createElement('iframe');
    again.src = "javascript:'<p>second</p>'";
    const loaded = new Promise(resolve => { again.onload = resolve; });
    document.body.append(again);
    const old = again.contentDocument, kept = again.contentWindow, now = kept.eval('(() => document)');
    check(hot(() => now() === old), 'first document of a window');
    await loaded;
    check(again.contentWindow === kept && again.contentDocument !== old, 'the window stays');
    check(hot(() => now() === again.contentDocument && get(window, 'document').call(kept) === again.contentDocument), 'second document of a window');

    for (const [name, set] of [['another origin', f => { f.src = other; }], ['a sandbox', f => { f.sandbox = 'allow-scripts'; f.srcdoc = '<p>a</p>'; }]]) {
      const far = (await frame(set)).contentWindow;
      for (const key of ['document', 'navigator', 'history', 'customElements']) {
        check(refused(() => far[key]), `${key} of ${name}`);
        check(hot(() => refused(() => get(window, key).call(far))), `borrowed ${key} of ${name}`);
      }
    }
    return issues;
  }, baseUrl.replace('127.0.0.1', 'localhost'));
  assert.deepEqual(borrowed, [], 'Borrowed members: ' + borrowed.join('; '));

  for (const host of ['insecure.test', 'localhost.invalid', '127.example.test']) {
    const url = 'http://' + host + '/';
    await page.route(url, route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><iframe></iframe>' }));
    await page.goto(url);
    assert.deepEqual(await page.evaluate(() => [isSecureContext, 'Worklet' in window, 'Worklet' in frames[0]]),
      [false, false, false], 'insecure window and inherited about:blank frame at ' + url);
  }

  console.log('html-dom-idl ok (' + (reference ? 'chromium' : native ? 'native' : 'node') + ')');
} finally {
  if (browser) await browser.close().catch(() => {});
  if (host) host.kill();
  server.close();
}
