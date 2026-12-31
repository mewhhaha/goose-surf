// What the driver runs inside a document: the nodes that it has handed out,
// the JSON clone of values, and the questions and changes that WebDriver
// defines over elements. The driver holds the only reference to the result.
(function (token) {
  'use strict';
  const ELEMENT = 'element-6066-11e4-a52e-4f735466cecf', SHADOW = 'shadow-6066-11e4-a52e-4f735466cecf';
  const WINDOW = 'window-fcc6-11e5-b4f8-330a88ab9d7f', FRAME = 'frame-075b-4da1-b6ba-e579c2d3230a';
  const HTML = 'http://www.w3.org/1999/xhtml', view = window, doc = document;
  const { isArray, from } = Array, { keys } = Object, { round, max, min, floor } = Math;
  const tag = value => Object.prototype.toString.call(value);
  const nodeType = Object.getOwnPropertyDescriptor(Node.prototype, 'nodeType').get;
  const PromiseOf = Promise;
  const kind = value => { try { return nodeType.call(value); } catch { return 0; } };
  const isShadow = value => kind(value) === 11 && !!value.host;
  const isElement = value => kind(value) === 1;
  const html = (element, ...names) => element.namespaceURI === HTML && (!names.length || names.includes(element.localName));
  class Failure { constructor(code, message, data) { this.code = code; this.message = message; this.data = data; } }
  const fail = (code, message, data) => { throw new Failure(code, message, data); };

  // Nodes, by the references that the driver handed out for them.
  const ids = new WeakMap(), nodes = new Map();
  let count = 0;
  const refer = node => {
    let id = ids.get(node);
    if (!id) { id = token + (++count).toString(16).padStart(12, '0'); ids.set(node, id); nodes.set(id, node); }
    return { [isShadow(node) ? SHADOW : ELEMENT]: id };
  };
  const stale = node => !node.isConnected || node.ownerDocument !== doc;
  const elementOf = id => {
    const node = nodes.get(id);
    if (!node || !isElement(node)) fail('no such element', `no such element: ${id}`);
    if (stale(node)) fail('stale element reference', 'the element is not in the document any more');
    return node;
  };
  const shadowOf = id => {
    const node = nodes.get(id);
    if (!node || !isShadow(node)) fail('no such shadow root', `no such shadow root: ${id}`);
    if (stale(node)) fail('detached shadow root', 'the shadow root is not in the document any more');
    return node;
  };

  const isWindow = value => { try { return value === value.window && value === value.self && typeof value.postMessage === 'function'; } catch { return false; } };
  // Where a window is: the places to take from the top window of its page.
  const pathOf = win => {
    const path = [];
    for (let w = win; w !== w.parent; w = w.parent) {
      let at = -1;
      for (let i = 0; i < w.parent.length; i++) if (w.parent[i] === w) { at = i; break; }
      if (at < 0) fail('stale element reference', 'the frame has gone');
      path.unshift(at);
    }
    return path;
  };
  const LISTS = /^\[object (Arguments|Array|DOMTokenList|FileList|HTMLAllCollection|HTMLCollection|HTMLFormControlsCollection|HTMLOptionsCollection|NodeList|RadioNodeList)\]$/;
  // The JSON clone of a value. A window becomes a marker for the driver.
  const clone = (value, seen = [], windows = []) => {
    if (value === undefined || value === null) return tag(value) === '[object HTMLAllCollection]' ? copy(value, seen, windows) : null;
    const type = typeof value;
    if (type === 'boolean' || type === 'string') return value;
    if (type === 'number') return Number.isFinite(value) ? value : null;
    if (type === 'bigint' || type === 'symbol') fail('javascript error', `a ${type} has no JSON form`);
    if (tag(value) === '[object HTMLAllCollection]') return copy(value, seen, windows);
    if (isElement(value)) {
      if (!value.isConnected) fail('stale element reference', 'the element is not in the document');
      if (value.ownerDocument !== doc) fail('javascript error', 'the element belongs to another document');
      return refer(value);
    }
    if (isShadow(value)) {
      if (!value.isConnected) fail('detached shadow root', 'the shadow root is not in the document');
      return refer(value);
    }
    if (isWindow(value)) {
      if (value.closed || !value.top) fail('no such window', 'the window has gone');
      const mark = { [WINDOW]: windows.length };
      windows.push(value);
      return mark;
    }
    if (seen.includes(value)) fail('javascript error', 'cyclic object value');
    if (typeof value.toJSON === 'function') return clone(value.toJSON(), [...seen, value], windows);
    if (type === 'function') return copy(value, seen, windows);
    return copy(value, seen, windows);
  };
  const copy = (value, seen, windows) => {
    const within = [...seen, value];
    if (isArray(value) || LISTS.test(tag(value))) {
      const list = [];
      for (let i = 0; i < value.length; i++) list.push(clone(value[i], within, windows));
      return list;
    }
    const result = {}, names = keys(value);
    // What a File has to say is all on its prototype.
    if (tag(value) === '[object File]') for (const key in value) if (typeof value[key] !== 'function') names.push(key);
    for (const key of names) result[key] = clone(value[key], within, windows);
    return result;
  };
  const revive = (value, windows) => {
    if (isArray(value)) return value.map(v => revive(v, windows));
    if (!value || typeof value !== 'object') return value;
    if (ELEMENT in value) return elementOf(value[ELEMENT]);
    if (SHADOW in value) return shadowOf(value[SHADOW]);
    if (WINDOW in value || FRAME in value) return windows[value[WINDOW] ?? value[FRAME]];
    const result = {};
    for (const key of keys(value)) result[key] = revive(value[key], windows);
    return result;
  };

  const thenable = value => value !== null && /^(object|function)$/.test(typeof value) && typeof value.then === 'function';
  const saying = error => {
    let message, stack = '';
    try { message = error instanceof Error || typeof error?.message === 'string' ? `${error.name ?? 'Error'}: ${error.message}` : String(error); } catch { message = 'an exception'; }
    try { stack = String(error?.stack ?? ''); } catch {}
    return { error: 'javascript error', message, stack };
  };
  let lastWindows = [];
  const answer = value => { const windows = [], result = clone(value, [], windows); lastWindows = windows; return { value: result, windows: windows.map(w => ({ path: pathOf(w), here: w.top === view.top })) }; };
  const caught = error => error instanceof Failure ? { error: error.code, message: error.message, data: error.data } : saying(error);
  const run = (body, args, asynchronous, waits, ...windows) => new PromiseOf(done => {
    const settle = value => { try { done(answer(value)); } catch (error) { done(caught(error)); } };
    const refuse = error => done(caught(error));
    try {
      const list = revive(args, windows);
      const later = value => { if (thenable(value)) value.then(settle, refuse); else settle(value); };
      if (asynchronous) list.push(later);
      const result = body.apply(view, list);
      if (!asynchronous) later(result);
      else if (thenable(result)) result.then(value => { if (!waits || value !== undefined) settle(value); }, refuse);
    } catch (error) { refuse(error); }
  });

  const style = element => view.getComputedStyle(element);
  const flatParent = node => node.assignedSlot || (isShadow(node.parentNode) ? node.parentNode.host : node.parentNode);
  const holds = (outer, inner) => { for (let n = inner; n; n = flatParent(n) || null) if (n === outer) return true; return false; };
  const rendered = element => element.getClientRects().length > 0;
  const displayed = element => {
    if (html(element, 'option', 'optgroup')) { const select = element.closest('select'); return !select || displayed(select); }
    if (html(element, 'input') && element.type === 'hidden') return false;
    if (element === doc.documentElement || element === doc.body) return style(element).display !== 'none';
    if (style(element).visibility !== 'visible') return false;
    for (let e = element; e; e = flatParent(e)) if (isElement(e) && (style(e).display === 'none' || Number(style(e).opacity) === 0)) return false;
    const box = element.getBoundingClientRect();
    return box.width > 0 && box.height > 0 || from(element.childNodes).some(n => n.nodeType === 3 && n.data.trim() || isElement(n) && displayed(n));
  };

  // The text that a reader of the flat tree sees.
  const BLOCK = /^(block|flex|grid|table|list-item|flow-root|table-row|table-caption)$/;
  const written = (element, out) => {
    const css = style(element);
    if (css.display === 'none') return;
    if (html(element, 'br')) { out.push('\n'); return; }
    if (html(element, 'script', 'style', 'noscript', 'template')) return;
    const block = BLOCK.test(css.display);
    if (block) out.push(null);
    const children = element.shadowRoot ? element.shadowRoot.childNodes
      : html(element, 'slot') && element.assignedNodes().length ? element.assignedNodes() : element.childNodes;
    for (const node of children) {
      if (isElement(node)) { written(node, out); continue; }
      if (node.nodeType !== 3 || style(element).visibility !== 'visible') continue;
      let text = node.data;
      if (!/^(pre|pre-wrap|break-spaces)$/.test(css.whiteSpace)) text = text.replace(css.whiteSpace === 'pre-line' ? /[ \t\f\r]+/g : /[ \t\n\f\r]+/g, ' ');
      if (css.textTransform === 'uppercase') text = text.toUpperCase();
      else if (css.textTransform === 'lowercase') text = text.toLowerCase();
      else if (css.textTransform === 'capitalize') text = text.replace(/(^|[^\p{L}\p{N}_'])(\p{L})/gu, (_, before, letter) => before + letter.toUpperCase());
      out.push(text);
    }
    if (block) out.push(null);
  };
  const textOf = element => {
    const out = [];
    written(element, out);
    let text = '';
    for (const part of out) {
      if (part === null) { if (text && !text.endsWith('\n')) text += '\n'; } else text += part.startsWith(' ') && /[ \n]$/.test(text) ? part.slice(1) : part;
    }
    return text.split('\n').map(line => line.replace(/^[ \t\f\r]+|[ \t\f\r]+$/g, '')).join('\n').replace(/^\n+|\n+$/g, '').replace(/\u00a0/g, ' ');
  };

  // The point of an element that the pointer goes to, within the viewport.
  // An inline element around a block begins with an empty line.
  const area = element => { const boxes = from(element.getClientRects()); return boxes.find(b => b.width > 0 && b.height > 0) ?? boxes[0]; };
  const centre = (element, box = area(element)) => {
    if (!box) return null;
    const left = max(0, min(box.x, box.x + box.width)), right = min(view.innerWidth, max(box.x, box.x + box.width));
    const top = max(0, min(box.y, box.y + box.height)), bottom = min(view.innerHeight, max(box.y, box.y + box.height));
    return { x: floor((left + right) / 2), y: floor((top + bottom) / 2), shown: right > left && bottom > top };
  };
  const paint = element => {
    const at = centre(element);
    return !element.isConnected || !at || !at.shown ? [] : element.getRootNode().elementsFromPoint(at.x, at.y);
  };
  const inView = element => paint(element).some(over => holds(element, over));
  const inside = element => {
    const box = area(element);
    return box && box.top >= 0 && box.left >= 0 && box.bottom <= view.innerHeight && box.right <= view.innerWidth;
  };
  const scrollTo = element => {
    if (!inView(element)) element.scrollIntoView({ behavior: 'instant', block: 'end', inline: 'nearest' });
  };
  const visible = element => rendered(element) && style(element).visibility === 'visible';

  const EDITS = /^(text|search|url|tel|email|password|date|month|week|time|datetime-local|number|range|color|file)$/;
  const BOOLEAN = {
    audio: 'autoplay controls loop muted', button: 'autofocus disabled formnovalidate', details: 'open', dialog: 'open', fieldset: 'disabled', form: 'novalidate',
    iframe: 'allowfullscreen', img: 'ismap', input: 'autofocus checked disabled formnovalidate multiple readonly required', menuitem: 'checked default disabled',
    ol: 'reversed', optgroup: 'disabled', option: 'disabled selected', script: 'async defer', select: 'autofocus disabled multiple required',
    textarea: 'autofocus disabled readonly required', track: 'default', video: 'autoplay controls loop muted',
  };
  const disabled = element => {
    if (html(element, 'option', 'optgroup')) return element.disabled || (element.parentElement ? html(element.parentElement, 'optgroup', 'select') && disabled(element.parentElement) : false);
    return element.namespaceURI === HTML && element.matches(':disabled');
  };
  const selectOf = option => {
    for (let e = option.parentElement; e; e = e.parentElement) if (html(e, 'select', 'datalist')) return e;
    return option;
  };
  const tell = (target, type, how = {}) => {
    const at = centre(target) ?? { x: 0, y: 0 };
    target.dispatchEvent(/^(click|mouse)/.test(type)
      ? new MouseEvent(type, { bubbles: true, cancelable: true, composed: true, view, clientX: at.x, clientY: at.y, ...how })
      : new Event(type, { bubbles: true, composed: type === 'input' }));
  };

  const STRATEGIES = {
    'css selector': (root, value) => root.querySelectorAll(value),
    'link text': (root, value) => from(root.querySelectorAll('a')).filter(a => textOf(a).trim() === value),
    'partial link text': (root, value) => from(root.querySelectorAll('a')).filter(a => textOf(a).includes(value)),
    'tag name': (root, value) => root.getElementsByTagName ? root.getElementsByTagName(value) : root.querySelectorAll(value),
    xpath: (root, value) => {
      const found = doc.evaluate(value, root, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null), list = [];
      for (let i = 0; i < found.snapshotLength; i++) list.push(found.snapshotItem(i));
      return list;
    },
  };

  const commands = {
    find({ using, value, element, shadow }) {
      const root = element ? elementOf(element) : shadow ? shadowOf(shadow) : doc;
      let list;
      try { list = from(STRATEGIES[using](root, value)); } catch (error) { fail('invalid selector', `${using} ${value}: ${error?.message ?? error}`); }
      return list.map(node => isElement(node) ? refer(node) : fail('invalid selector', 'the selector gave something other than an element'));
    },
    active() {
      const element = doc.activeElement;
      if (!element) fail('no such element', 'no element has the focus');
      return refer(element);
    },
    // Null for a closed root, which only the driver can come by.
    shadow({ id }) { const root = elementOf(id).shadowRoot; return root && refer(root); },
    hold({ id }) { refer(elementOf(id)); return null; },
    selected({ id }) {
      const element = elementOf(id);
      return html(element, 'input') && /^(checkbox|radio)$/.test(element.type) ? element.checked : html(element, 'option') ? element.selected : false;
    },
    attribute({ id, name }) {
      const element = elementOf(id);
      if (element.namespaceURI === HTML && (BOOLEAN[element.localName]?.split(' ').includes(name.toLowerCase()) || /^(hidden|itemscope)$/i.test(name)))
        return element.hasAttribute(name) ? 'true' : null;
      return element.getAttribute(name);
    },
    css({ id, name }) { const element = elementOf(id); return doc.contentType === 'text/xml' && element.namespaceURI !== HTML ? '' : style(element).getPropertyValue(name); },
    text({ id }) { return textOf(elementOf(id)); },
    name({ id }) { const { prefix, localName } = elementOf(id); return prefix ? `${prefix}:${localName}` : localName; },
    rect({ id }) {
      const box = elementOf(id).getBoundingClientRect();
      return { x: box.x + view.scrollX, y: box.y + view.scrollY, width: box.width, height: box.height };
    },
    enabled({ id }) { const element = elementOf(id); return !/(^|[/+])xml$/.test(doc.contentType) || doc.contentType === 'application/xhtml+xml' ? !disabled(element) : false; },
    displayed({ id }) { return displayed(elementOf(id)); },
    title() { return doc.title; },
    source() { return doc.documentElement ? doc.contentType === 'text/html' ? doc.documentElement.outerHTML : new XMLSerializer().serializeToString(doc) : ''; },
    state() { return { ready: doc.readyState, url: doc.URL }; },
    size() { return { width: view.innerWidth, height: view.innerHeight }; },
    centre({ id }) { const at = centre(elementOf(id)); return at && { x: at.x, y: at.y }; },
    // Brings an element into the viewport for its picture.
    picture({ id }) {
      const element = elementOf(id);
      if (!inside(element)) element.scrollIntoView({ behavior: 'instant', block: 'end', inline: 'nearest' });
      const box = element.getBoundingClientRect();
      const left = max(0, box.x), top = max(0, box.y);
      return { x: left, y: top, width: min(view.innerWidth, box.x + box.width) - left, height: min(view.innerHeight, box.y + box.height) - top };
    },
    clicking({ id }) {
      const element = elementOf(id);
      if (html(element, 'input') && element.type === 'file') fail('invalid argument', 'a file input takes its files from Element Send Keys');
      const container = html(element, 'option', 'optgroup') ? selectOf(element) : element;
      scrollTo(container);
      const over = paint(container);
      if (!over.some(e => holds(container, e))) fail('element not interactable', 'the element is not in view');
      if (!holds(container, over[0])) fail('element click intercepted', `another element, <${over[0].localName}>, is in front of the element`);
      if (!html(element, 'option')) { const at = centre(container); return { x: at.x, y: at.y }; }
      for (const type of ['mouseover', 'mousemove', 'mousedown']) tell(container, type);
      container.focus();
      if (!disabled(element)) {
        const before = element.selected;
        if (container.multiple) element.selected = !before; else element.selected = true;
        tell(container, 'input');
        if (element.selected !== before) tell(container, 'change');
      }
      tell(container, 'mouseup');
      tell(container, 'click');
      return null;
    },
    clear({ id }) {
      const element = elementOf(id), field = html(element, 'input', 'textarea');
      const editable = !field && (element.isContentEditable || doc.designMode === 'on');
      if (field ? html(element, 'input') && !EDITS.test(element.type) || element.readOnly || element.hasAttribute('readonly') || disabled(element) : !editable) fail('invalid element state', 'the element cannot be edited');
      scrollTo(element);
      if (!inView(element) && !visible(element) || !centre(element)?.shown) fail('element not interactable', 'the element is not in view');
      if (field) {
        const files = element.type === 'file';
        if (files ? !element.files.length : element.value === '' && element.validity.valid) return null;
        element.focus();
        element.value = '';
        tell(element, 'change');
        element.blur();
        return null;
      }
      if (element.innerHTML === '') return null;
      element.focus();
      element.innerHTML = '';
      element.blur();
      return null;
    },
    // Gets an element ready for keys: what kind of typing it takes, if any.
    typing({ id, text, strict }) {
      const element = elementOf(id);
      const file = html(element, 'input') && element.type === 'file';
      if (file && !strict) return { file: true, multiple: element.multiple, files: element.files.length };
      if (rendered(element) && !inView(element)) element.scrollIntoView({ behavior: 'instant', block: 'end', inline: 'nearest' });
      const root = element.getRootNode(), whole = element === doc.body || element === doc.documentElement;
      const focused = () => root.activeElement === element || !!element.shadowRoot?.activeElement;
      if (!whole && !visible(element)) fail('element not interactable', 'the element is not visible');
      const had = focused();
      if (!had) element.focus();
      if (!focused() && !whole) fail('element not interactable', 'the element cannot have the focus');
      if (file) return { file: true, multiple: element.multiple, files: element.files.length };
      if (html(element, 'input') && /^(color|date|datetime-local|month|range|time|week)$/.test(element.type)) {
        if (element.readOnly || disabled(element)) fail('element not interactable', 'the element cannot be edited');
        const before = element.value;
        element.value = text;
        if (element.validity.badInput) fail('invalid argument', `the ${element.type} input does not take ${text}`);
        if (element.value !== before) { tell(element, 'input'); tell(element, 'change'); }
        return { done: true };
      }
      if (!had) {
        if (html(element, 'input', 'textarea')) { try { element.setSelectionRange(element.value.length, element.value.length); } catch {} }
        else if (element.isContentEditable) { const range = doc.createRange(); range.selectNodeContents(element); range.collapse(false); const s = view.getSelection(); s.removeAllRanges(); s.addRange(range); }
      }
      return {};
    },
    // The element that holds the frame at a place among a window's frames.
    ownerAt({ index }) {
      const win = view[index], search = root => {
        for (const e of root.querySelectorAll('*')) {
          if (html(e, 'iframe', 'frame', 'object', 'embed') && e.contentWindow === win) return e;
          const found = e.shadowRoot && search(e.shadowRoot);
          if (found) return found;
        }
        return null;
      };
      return win ? search(doc) : null;
    },
    frames() { return view.length; },
    mark({ index, name }) { lastWindows[index][name] = true; return null; },
    unmark({ index, name }) { delete lastWindows[index][name]; return null; },
    marked({ name }) { return Object.prototype.hasOwnProperty.call(view, name); },
  };
  return {
    call(name, args) {
      try { return { value: commands[name](args) }; } catch (error) {
        if (error instanceof Failure) return { error: error.code, message: error.message, data: error.data };
        return { ...saying(error), error: 'unknown error' };
      }
    },
    owner: args => commands.ownerAt(args),
    node: id => elementOf(id),
    refer,
    frame: index => view[index],
    property(id, name) { try { return answer(elementOf(id)[name]); } catch (error) { return caught(error); } },
    // Where the content of a frame begins, in the viewport of this document.
    offset(element) {
      const box = element.getBoundingClientRect(), css = style(element), n = text => parseFloat(text) || 0;
      return { x: box.x + element.clientLeft + n(css.paddingLeft), y: box.y + element.clientTop + n(css.paddingTop) };
    },
    // What a BiDi client's own references are asked about. The middle is that
    // of the very first box, empty or not.
    centre(element) { if (element.nodeType !== 1) return false; const at = centre(element, element.getClientRects()[0]); return at && { x: at.x, y: at.y }; },
    takesFiles: element => element.nodeType !== 1 ? {} : { is: html(element, 'input') ? element.type : element.localName, disabled: disabled(element), multiple: !!element.multiple },
    fullscreen: () => doc.documentElement.requestFullscreen(),
    windowed: () => doc.fullscreenElement ? doc.exitFullscreen() : null,
    run,
  };
})
