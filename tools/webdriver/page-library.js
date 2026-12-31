// What the driver runs inside a document: the JSON clone of values, and the
// questions and changes that WebDriver defines over elements. The driver holds
// the only reference to the result, and hands it the nodes that they are about.
(function () {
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
  class Failure { constructor(code, message, stack = '') { this.code = code; this.message = message; this.stack = stack; } }
  const fail = (code, message) => { throw new Failure(code, message); };

  // Checks a node that a client's reference was to.
  const stale = node => !node.isConnected || node.ownerDocument !== doc;
  const elementOf = node => {
    if (!isElement(node)) fail('no such element', 'the node is not an element');
    if (stale(node)) fail('stale element reference', 'the element is not in the document any more');
    return node;
  };
  const shadowOf = node => {
    if (!isShadow(node)) fail('no such shadow root', 'the node is not a shadow root');
    if (stale(node)) fail('detached shadow root', 'the shadow root is not in the document any more');
    return node;
  };

  const isWindow = value => { try { return value === value.window && value === value.self && typeof value.postMessage === 'function'; } catch { return false; } };
  const LISTS = /^\[object (Arguments|Array|DOMTokenList|FileList|HTMLAllCollection|HTMLCollection|HTMLFormControlsCollection|HTMLOptionsCollection|NodeList|RadioNodeList)\]$/;
  // The JSON clone of a value. Its nodes and windows get their names later.
  const clone = (value, seen = []) => {
    if (value === undefined || value === null) return tag(value) === '[object HTMLAllCollection]' ? copy(value, seen) : null;
    const type = typeof value;
    if (type === 'boolean' || type === 'string') return value;
    if (type === 'number') return Number.isFinite(value) ? value : null;
    if (type === 'bigint' || type === 'symbol') fail('javascript error', `a ${type} has no JSON form`);
    if (tag(value) === '[object HTMLAllCollection]') return copy(value, seen);
    if (isElement(value)) {
      if (!value.isConnected) fail('stale element reference', 'the element is not in the document');
      if (value.ownerDocument !== doc) fail('javascript error', 'the element belongs to another document');
      return value;
    }
    if (isShadow(value)) {
      if (!value.isConnected) fail('detached shadow root', 'the shadow root is not in the document');
      return value;
    }
    if (isWindow(value)) {
      if (value.closed || !value.top) fail('no such window', 'the window has gone');
      return value;
    }
    if (seen.includes(value)) fail('javascript error', 'cyclic object value');
    if (typeof value.toJSON === 'function') return clone(value.toJSON(), [...seen, value]);
    return copy(value, seen);
  };
  const copy = (value, seen) => {
    const within = [...seen, value];
    if (isArray(value) || LISTS.test(tag(value))) {
      const list = [];
      for (let i = 0; i < value.length; i++) list.push(clone(value[i], within));
      return list;
    }
    const result = {}, names = keys(value);
    // What a File has to say is all on its prototype.
    if (tag(value) === '[object File]') for (const key in value) if (typeof value[key] !== 'function') names.push(key);
    for (const key of names) result[key] = clone(value[key], within);
    return result;
  };
  // The other way around. A reference is a place in the list of what it is to.
  const revive = (value, objects) => {
    if (isArray(value)) return value.map(v => revive(v, objects));
    if (!value || typeof value !== 'object') return value;
    if (ELEMENT in value) return elementOf(objects[value[ELEMENT]]);
    if (SHADOW in value) return shadowOf(objects[value[SHADOW]]);
    if (WINDOW in value || FRAME in value) return objects[value[WINDOW] ?? value[FRAME]];
    const result = {};
    for (const key of keys(value)) result[key] = revive(value[key], objects);
    return result;
  };

  const thenable = value => value !== null && /^(object|function)$/.test(typeof value) && typeof value.then === 'function';
  // What a script threw, as a failure of the command that ran it.
  const thrown = (error, code = 'javascript error') => {
    if (error instanceof Failure) return error;
    let message, stack = '';
    try { message = error instanceof Error || typeof error?.message === 'string' ? `${error.name ?? 'Error'}: ${error.message}` : String(error); } catch { message = 'an exception'; }
    try { stack = String(error?.stack ?? ''); } catch {}
    return new Failure(code, message, stack);
  };
  const failure = ({ code, message, stack }) => ({ error: code, message, stack });
  const run = (body, args, asynchronous, waits, ...objects) => new PromiseOf(done => {
    const refuse = error => done(failure(thrown(error)));
    const settle = value => { try { done({ value: clone(value) }); } catch (error) { refuse(error); } };
    try {
      const list = revive(args, objects);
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

  // Each gets its arguments, and the node that it is about if there is one.
  const commands = {
    find({ using, value }, root = doc) {
      let list;
      try { list = from(STRATEGIES[using](root, value)); } catch (error) { fail('invalid selector', `${using} ${value}: ${error?.message ?? error}`); }
      return list.map(node => isElement(node) ? node : fail('invalid selector', 'the selector gave something other than an element'));
    },
    active() {
      return doc.activeElement || fail('no such element', 'no element has the focus');
    },
    // Null for a closed root, which only the driver can come by.
    shadow(_, element) { return element.shadowRoot; },
    check() { return null; },
    property({ name }, element) { try { return clone(element[name]); } catch (error) { throw thrown(error); } },
    selected(_, element) {
      return html(element, 'input') && /^(checkbox|radio)$/.test(element.type) ? element.checked : html(element, 'option') ? element.selected : false;
    },
    attribute({ name }, element) {
      if (element.namespaceURI === HTML && (BOOLEAN[element.localName]?.split(' ').includes(name.toLowerCase()) || /^(hidden|itemscope)$/i.test(name)))
        return element.hasAttribute(name) ? 'true' : null;
      return element.getAttribute(name);
    },
    css({ name }, element) { return doc.contentType === 'text/xml' && element.namespaceURI !== HTML ? '' : style(element).getPropertyValue(name); },
    text(_, element) { return textOf(element); },
    name(_, { prefix, localName }) { return prefix ? `${prefix}:${localName}` : localName; },
    rect(_, element) {
      const box = element.getBoundingClientRect();
      return { x: box.x + view.scrollX, y: box.y + view.scrollY, width: box.width, height: box.height };
    },
    enabled(_, element) { return !/(^|[/+])xml$/.test(doc.contentType) || doc.contentType === 'application/xhtml+xml' ? !disabled(element) : false; },
    displayed(_, element) { return displayed(element); },
    title() { return doc.title; },
    source() { return doc.documentElement ? doc.contentType === 'text/html' ? doc.documentElement.outerHTML : new XMLSerializer().serializeToString(doc) : ''; },
    state() { return { ready: doc.readyState, url: doc.URL }; },
    size() { return { width: view.innerWidth, height: view.innerHeight }; },
    centre(_, element) { const at = centre(element); return at && { x: at.x, y: at.y }; },
    // Brings an element into the viewport for its picture.
    picture(_, element) {
      if (!inside(element)) element.scrollIntoView({ behavior: 'instant', block: 'end', inline: 'nearest' });
      const box = element.getBoundingClientRect();
      const left = max(0, box.x), top = max(0, box.y);
      return { x: left, y: top, width: min(view.innerWidth, box.x + box.width) - left, height: min(view.innerHeight, box.y + box.height) - top };
    },
    clicking(_, element) {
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
    clear(_, element) {
      const field = html(element, 'input', 'textarea');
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
    typing({ text, strict }, element) {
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
    frames() { return view.length; },
  };
  return {
    call(name, args, node, shadow) {
      try { return { value: commands[name](args, node && (shadow ? shadowOf(node) : elementOf(node))) }; } catch (error) { return failure(thrown(error, 'unknown error')); }
    },
    // The element that holds the frame at a place among a window's frames.
    owner(index) {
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
