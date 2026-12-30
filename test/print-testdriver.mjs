// CDP-backed testdriver.js scripted action bridge for print-reftest execution.
// Uses ordinary CDP Runtime.addBinding, Page.addScriptToEvaluateOnNewDocument,
// and Input.dispatch* commands with zero loading-policy or engine bypasses.

export const TESTDRIVER_BINDING_NAME = '__ks_print_td_wake';

const MOD_ALT = 1;
const MOD_CTRL = 2;
const MOD_META = 4;
const MOD_SHIFT = 8;

const MODIFIER_BIT = {
  Alt: MOD_ALT,
  Control: MOD_CTRL,
  Meta: MOD_META,
  Shift: MOD_SHIFT,
};

const BUTTON_NAME = ['left', 'middle', 'right', 'back', 'forward'];
const BUTTON_BIT = [1, 4, 2, 8, 16];

// W3C WebDriver keyboard code points (https://w3c.github.io/webdriver/#keyboard-actions).
const SPECIAL_KEYS = {
  '\uE000': { key: 'Unidentified', code: '', vk: 0 },
  '\uE001': { key: 'Cancel', code: 'Cancel', vk: 3 },
  '\uE002': { key: 'Help', code: 'Help', vk: 6 },
  '\uE003': { key: 'Backspace', code: 'Backspace', vk: 8 },
  '\uE004': { key: 'Tab', code: 'Tab', vk: 9 },
  '\uE005': { key: 'Clear', code: 'Clear', vk: 12 },
  '\uE006': { key: 'Enter', code: 'Enter', vk: 13, text: '\r' },
  '\uE007': { key: 'Enter', code: 'NumpadEnter', vk: 13, text: '\r', location: 3 },
  '\uE008': { key: 'Shift', code: 'ShiftLeft', vk: 16, location: 1 },
  '\uE009': { key: 'Control', code: 'ControlLeft', vk: 17, location: 1 },
  '\uE00A': { key: 'Alt', code: 'AltLeft', vk: 18, location: 1 },
  '\uE00B': { key: 'Pause', code: 'Pause', vk: 19 },
  '\uE00C': { key: 'Escape', code: 'Escape', vk: 27 },
  '\uE00D': { key: ' ', code: 'Space', vk: 32, text: ' ' },
  '\uE00E': { key: 'PageUp', code: 'PageUp', vk: 33 },
  '\uE00F': { key: 'PageDown', code: 'PageDown', vk: 34 },
  '\uE010': { key: 'End', code: 'End', vk: 35 },
  '\uE011': { key: 'Home', code: 'Home', vk: 36 },
  '\uE012': { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 },
  '\uE013': { key: 'ArrowUp', code: 'ArrowUp', vk: 38 },
  '\uE014': { key: 'ArrowRight', code: 'ArrowRight', vk: 39 },
  '\uE015': { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
  '\uE016': { key: 'Insert', code: 'Insert', vk: 45 },
  '\uE017': { key: 'Delete', code: 'Delete', vk: 46 },
  '\uE018': { key: ';', code: 'Semicolon', vk: 186, text: ';' },
  '\uE019': { key: '=', code: 'Equal', vk: 187, text: '=' },
  '\uE01A': { key: '0', code: 'Numpad0', vk: 96, text: '0', location: 3 },
  '\uE01B': { key: '1', code: 'Numpad1', vk: 97, text: '1', location: 3 },
  '\uE01C': { key: '2', code: 'Numpad2', vk: 98, text: '2', location: 3 },
  '\uE01D': { key: '3', code: 'Numpad3', vk: 99, text: '3', location: 3 },
  '\uE01E': { key: '4', code: 'Numpad4', vk: 100, text: '4', location: 3 },
  '\uE01F': { key: '5', code: 'Numpad5', vk: 101, text: '5', location: 3 },
  '\uE020': { key: '6', code: 'Numpad6', vk: 102, text: '6', location: 3 },
  '\uE021': { key: '7', code: 'Numpad7', vk: 103, text: '7', location: 3 },
  '\uE022': { key: '8', code: 'Numpad8', vk: 104, text: '8', location: 3 },
  '\uE023': { key: '9', code: 'Numpad9', vk: 105, text: '9', location: 3 },
  '\uE024': { key: '*', code: 'NumpadMultiply', vk: 106, text: '*', location: 3 },
  '\uE025': { key: '+', code: 'NumpadAdd', vk: 107, text: '+', location: 3 },
  '\uE026': { key: ',', code: 'NumpadComma', vk: 108, text: ',', location: 3 },
  '\uE027': { key: '-', code: 'NumpadSubtract', vk: 109, text: '-', location: 3 },
  '\uE028': { key: '.', code: 'NumpadDecimal', vk: 110, text: '.', location: 3 },
  '\uE029': { key: '/', code: 'NumpadDivide', vk: 111, text: '/', location: 3 },
  '\uE031': { key: 'F1', code: 'F1', vk: 112 },
  '\uE032': { key: 'F2', code: 'F2', vk: 113 },
  '\uE033': { key: 'F3', code: 'F3', vk: 114 },
  '\uE034': { key: 'F4', code: 'F4', vk: 115 },
  '\uE035': { key: 'F5', code: 'F5', vk: 116 },
  '\uE036': { key: 'F6', code: 'F6', vk: 117 },
  '\uE037': { key: 'F7', code: 'F7', vk: 118 },
  '\uE038': { key: 'F8', code: 'F8', vk: 119 },
  '\uE039': { key: 'F9', code: 'F9', vk: 120 },
  '\uE03A': { key: 'F10', code: 'F10', vk: 121 },
  '\uE03B': { key: 'F11', code: 'F11', vk: 122 },
  '\uE03C': { key: 'F12', code: 'F12', vk: 123 },
  '\uE03D': { key: 'Meta', code: 'MetaLeft', vk: 91, location: 1 },
  '\uE050': { key: 'Shift', code: 'ShiftRight', vk: 16, location: 2 },
  '\uE051': { key: 'Control', code: 'ControlRight', vk: 17, location: 2 },
  '\uE052': { key: 'Alt', code: 'AltRight', vk: 18, location: 2 },
  '\uE053': { key: 'Meta', code: 'MetaRight', vk: 92, location: 2 },
};

const PUNCTUATION_KEYS = {
  ' ': { code: 'Space', vk: 32 },
  '\n': { key: 'Enter', code: 'Enter', vk: 13, text: '\r' },
  '\r': { key: 'Enter', code: 'Enter', vk: 13, text: '\r' },
  '\t': { key: 'Tab', code: 'Tab', vk: 9, text: '' },
  '-': { code: 'Minus', vk: 189 },
  '_': { code: 'Minus', vk: 189, shifted: true },
  '=': { code: 'Equal', vk: 187 },
  '+': { code: 'Equal', vk: 187, shifted: true },
  '[': { code: 'BracketLeft', vk: 219 },
  '{': { code: 'BracketLeft', vk: 219, shifted: true },
  ']': { code: 'BracketRight', vk: 221 },
  '}': { code: 'BracketRight', vk: 221, shifted: true },
  '\\': { code: 'Backslash', vk: 220 },
  '|': { code: 'Backslash', vk: 220, shifted: true },
  ';': { code: 'Semicolon', vk: 186 },
  ':': { code: 'Semicolon', vk: 186, shifted: true },
  "'": { code: 'Quote', vk: 222 },
  '"': { code: 'Quote', vk: 222, shifted: true },
  '`': { code: 'Backquote', vk: 192 },
  '~': { code: 'Backquote', vk: 192, shifted: true },
  ',': { code: 'Comma', vk: 188 },
  '<': { code: 'Comma', vk: 188, shifted: true },
  '.': { code: 'Period', vk: 190 },
  '>': { code: 'Period', vk: 190, shifted: true },
  '/': { code: 'Slash', vk: 191 },
  '?': { code: 'Slash', vk: 191, shifted: true },
  '!': { code: 'Digit1', vk: 49, shifted: true },
  '@': { code: 'Digit2', vk: 50, shifted: true },
  '#': { code: 'Digit3', vk: 51, shifted: true },
  '$': { code: 'Digit4', vk: 52, shifted: true },
  '%': { code: 'Digit5', vk: 53, shifted: true },
  '^': { code: 'Digit6', vk: 54, shifted: true },
  '&': { code: 'Digit7', vk: 55, shifted: true },
  '*': { code: 'Digit8', vk: 56, shifted: true },
  '(': { code: 'Digit9', vk: 57, shifted: true },
  ')': { code: 'Digit0', vk: 48, shifted: true },
};

export function resolveKey(value) {
  if (typeof value !== 'string' || !value.length) {
    throw new Error('Invalid key value');
  }
  const special = SPECIAL_KEYS[value];
  if (special) return { shifted: false, location: 0, text: '', ...special };
  const punct = PUNCTUATION_KEYS[value];
  if (punct) return { key: value, text: value, shifted: false, location: 0, ...punct };
  if (/^[a-z]$/.test(value)) {
    const upper = value.toUpperCase();
    return { key: value, code: 'Key' + upper, vk: upper.charCodeAt(0), text: value, shifted: false, location: 0 };
  }
  if (/^[A-Z]$/.test(value)) {
    return { key: value, code: 'Key' + value, vk: value.charCodeAt(0), text: value, shifted: true, location: 0 };
  }
  if (/^[0-9]$/.test(value)) {
    return { key: value, code: 'Digit' + value, vk: value.charCodeAt(0), text: value, shifted: false, location: 0 };
  }
  return { key: value, code: '', vk: 0, text: value, shifted: false, location: 0 };
}

export const TESTDRIVER_INIT_SCRIPT = `(() => {
  const BINDING = ${JSON.stringify(TESTDRIVER_BINDING_NAME)};
  function ensureStore(win) {
    if (!win.__ks_print_td) {
      win.__ks_print_td = { seq: 0, queue: [], pending: Object.create(null) };
    }
    return win.__ks_print_td;
  }
  function getStore() {
    try {
      if (globalThis.top && globalThis.top !== globalThis && globalThis.top.__ks_print_td) {
        return { td: globalThis.top.__ks_print_td, host: globalThis.top };
      }
    } catch {}
    return { td: ensureStore(globalThis), host: globalThis };
  }
  ensureStore(globalThis);

  function frameOffset(el) {
    let x = 0, y = 0;
    let win = (el && el.ownerDocument && el.ownerDocument.defaultView) || globalThis;
    try {
      while (win && win !== win.top) {
        const fe = win.frameElement;
        if (!fe) break;
        const r = fe.getBoundingClientRect();
        const cs = fe.ownerDocument && fe.ownerDocument.defaultView
          ? fe.ownerDocument.defaultView.getComputedStyle(fe) : null;
        x += r.left + (parseFloat(cs && cs.borderLeftWidth) || 0) + (parseFloat(cs && cs.paddingLeft) || 0);
        y += r.top + (parseFloat(cs && cs.borderTopWidth) || 0) + (parseFloat(cs && cs.paddingTop) || 0);
        win = win.parent;
      }
    } catch {}
    return { x, y };
  }

  function elementCenter(el) {
    if (!el || typeof el.getBoundingClientRect !== 'function') {
      throw new Error('Expected a DOM element');
    }
    const off = frameOffset(el);
    const rects = typeof el.getClientRects === 'function' ? el.getClientRects() : null;
    const r = rects && rects.length ? rects[0] : el.getBoundingClientRect();
    const win = (el.ownerDocument && el.ownerDocument.defaultView) || globalThis;
    const left = Math.max(0, r.left);
    const right = Math.min(win.innerWidth, r.right);
    const top = Math.max(0, r.top);
    const bottom = Math.min(win.innerHeight, r.bottom);
    return { x: off.x + 0.5 * (left + right), y: off.y + 0.5 * (top + bottom) };
  }

  function normalizeOrigin(origin) {
    if (origin === undefined || origin === null || origin === 'viewport' || origin === 'pointer') {
      return origin == null ? 'viewport' : origin;
    }
    if (typeof origin === 'object' && typeof origin.getBoundingClientRect === 'function') {
      const c = elementCenter(origin);
      return { type: 'point', x: c.x, y: c.y };
    }
    throw new Error('Unsupported action origin');
  }

  function request(action, args) {
    const { td, host } = getStore();
    const id = ++td.seq;
    return new Promise((resolve, reject) => {
      td.pending[id] = { resolve, reject };
      td.queue.push({ id, action, args });
      try {
        const ring = host[BINDING] || globalThis[BINDING];
        if (typeof ring === 'function') ring(String(id));
      } catch {}
    });
  }

  function install(v) {
    if (!v || typeof v !== 'object') return;
    v.in_automation = true;
    v.set_test_context = function () {};
    v.click = function (element, coords) {
      let x, y;
      if (coords && Number.isFinite(coords.x) && Number.isFinite(coords.y)) {
        const off = frameOffset(element);
        x = off.x + coords.x;
        y = off.y + coords.y;
      } else {
        ({ x, y } = elementCenter(element));
      }
      return request('click', { x, y });
    };
    v.send_keys = function (element, keys) {
      if (element && typeof element.focus === 'function') {
        const doc = element.ownerDocument;
        if (!doc || doc.activeElement !== element) element.focus();
      }
      return request('send_keys', { keys: String(keys) });
    };
    v.action_sequence = function (actions) {
      if (!Array.isArray(actions)) return Promise.reject(new Error('actions must be an array'));
      let normalized;
      try {
        normalized = actions.map(source => ({
          id: source.id,
          type: source.type,
          parameters: source.parameters ? { ...source.parameters } : undefined,
          actions: (source.actions || []).map(action => {
            const copy = { ...action };
            if ('origin' in copy) copy.origin = normalizeOrigin(copy.origin);
            return copy;
          }),
        }));
      } catch (err) {
        return Promise.reject(err);
      }
      return request('action_sequence', { actions: normalized });
    };
  }

  let currentInternal = globalThis.test_driver_internal;
  if (currentInternal) install(currentInternal);
  Object.defineProperty(globalThis, 'test_driver_internal', {
    configurable: true,
    enumerable: true,
    get() { return currentInternal; },
    set(value) {
      currentInternal = value;
      install(value);
    },
  });
})();`;

const DRAIN_EXPRESSION = `(() => {
  const t = globalThis.__ks_print_td;
  if (!t || !t.queue.length) return '[]';
  return JSON.stringify(t.queue.splice(0));
})()`;

function settleExpression(id, error, result) {
  const tail = error
    ? `p.reject(new Error(${JSON.stringify(error)}))`
    : `p.resolve(${JSON.stringify(result)})`;
  return `(() => {
    const t = globalThis.__ks_print_td;
    const p = t && t.pending[${id}];
    if (!p) return;
    delete t.pending[${id}];
    ${tail};
  })()`;
}

function isTransientContextError(err) {
  const msg = String((err && err.message) || err);
  return /Execution context was destroyed|Cannot find context|Target closed|Session closed|detached|has been closed/i.test(msg);
}

export async function attachPrintTestdriver(page) {
  const session = await page.context().newCDPSession(page);
  await session.send('Runtime.enable');
  await session.send('Runtime.addBinding', { name: TESTDRIVER_BINDING_NAME });
  await page.addInitScript(TESTDRIVER_INIT_SCRIPT);

  const state = {
    x: 0,
    y: 0,
    buttons: 0,
    modifiers: 0,
    heldKeys: new Set(),
    clickCount: 0,
    lastClickAt: 0,
    lastClickX: 0,
    lastClickY: 0,
    pen: false,
  };
  const touches = new Map();
  let nextTouchId = 0;
  let draining = null;
  let pendingWake = false;
  let disposed = false;
  let executed = 0;

  async function mouse(type, extra) {
    await session.send('Input.dispatchMouseEvent', {
      type,
      x: state.x,
      y: state.y,
      modifiers: state.modifiers,
      buttons: state.buttons,
      ...(state.pen ? { pointerType: 'pen' } : null),
      ...extra,
    });
  }

  async function pointerMove(x, y) {
    state.x = x;
    state.y = y;
    await mouse('mouseMoved', { button: 'none' });
  }

  async function pointerDown(button = 0) {
    const name = BUTTON_NAME[button] ?? 'left';
    const bit = BUTTON_BIT[button] ?? 1;
    const now = Date.now();
    if (button === 0 && now - state.lastClickAt < 500 &&
        Math.hypot(state.x - state.lastClickX, state.y - state.lastClickY) <= 4) {
      state.clickCount += 1;
    } else {
      state.clickCount = 1;
    }
    state.lastClickAt = now;
    state.lastClickX = state.x;
    state.lastClickY = state.y;
    state.buttons |= bit;
    await mouse('mousePressed', { button: name, clickCount: state.clickCount });
  }

  async function pointerUp(button = 0) {
    const name = BUTTON_NAME[button] ?? 'left';
    const bit = BUTTON_BIT[button] ?? 1;
    state.buttons &= ~bit;
    await mouse('mouseReleased', { button: name, clickCount: state.clickCount || 1 });
  }

  async function click(x, y) {
    state.pen = false;
    await pointerMove(x, y);
    await pointerDown(0);
    await pointerUp(0);
  }

  async function keyDown(value) {
    const k = { ...resolveKey(value) };
    if ((state.modifiers & MOD_SHIFT) && /^[a-z]$/.test(k.key)) {
      k.key = k.key.toUpperCase();
      if (k.text) k.text = k.text.toUpperCase();
    }
    const bit = MODIFIER_BIT[k.key];
    const autoRepeat = state.heldKeys.has(value);
    state.heldKeys.add(value);
    if (!bit) state.lastClickAt = 0;
    if (bit) state.modifiers |= bit;
    const modifiers = state.modifiers | (k.shifted ? MOD_SHIFT : 0);
    await session.send('Input.dispatchKeyEvent', {
      type: k.text ? 'keyDown' : 'rawKeyDown',
      key: k.key,
      code: k.code,
      windowsVirtualKeyCode: k.vk,
      nativeVirtualKeyCode: k.vk,
      modifiers,
      autoRepeat,
      location: k.location || 0,
      ...(k.text ? { text: k.text, unmodifiedText: k.text } : null),
    });
  }

  async function keyUp(value) {
    const k = { ...resolveKey(value) };
    if ((state.modifiers & MOD_SHIFT) && /^[a-z]$/.test(k.key)) {
      k.key = k.key.toUpperCase();
      if (k.text) k.text = k.text.toUpperCase();
    }
    const bit = MODIFIER_BIT[k.key];
    state.heldKeys.delete(value);
    if (bit) state.modifiers &= ~bit;
    const modifiers = state.modifiers | (k.shifted ? MOD_SHIFT : 0);
    await session.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: k.key,
      code: k.code,
      windowsVirtualKeyCode: k.vk,
      nativeVirtualKeyCode: k.vk,
      modifiers,
      location: k.location || 0,
    });
  }

  async function sendKeys(keys) {
    for (const ch of Array.from(String(keys))) {
      await keyDown(ch);
      await keyUp(ch);
    }
  }

  function resolvePoint(action, currentX, currentY) {
    const origin = action.origin ?? 'viewport';
    const dx = Number(action.x ?? 0);
    const dy = Number(action.y ?? 0);
    if (origin === 'pointer') return { x: currentX + dx, y: currentY + dy };
    if (origin === 'viewport') return { x: dx, y: dy };
    if (origin && typeof origin === 'object' && origin.type === 'point') {
      return { x: Number(origin.x) + dx, y: Number(origin.y) + dy };
    }
    throw new Error('Unsupported action origin');
  }

  async function runAction(source, action) {
    if (source.type === 'key') {
      if (action.type === 'keyDown') return keyDown(action.value);
      if (action.type === 'keyUp') return keyUp(action.value);
      return;
    }
    if (source.type === 'pointer') {
      if (action.type === 'pointerMove') {
        const pt = resolvePoint(action, state.x, state.y);
        return pointerMove(pt.x, pt.y);
      }
      if (action.type === 'pointerDown') return pointerDown(action.button ?? 0);
      if (action.type === 'pointerUp') return pointerUp(action.button ?? 0);
      return;
    }
    if (source.type === 'wheel' && action.type === 'scroll') {
      const pt = resolvePoint(action, state.x, state.y);
      state.x = pt.x;
      state.y = pt.y;
      return mouse('mouseWheel', {
        deltaX: Number(action.deltaX ?? 0),
        deltaY: Number(action.deltaY ?? 0),
      });
    }
  }

  async function runActions(sources) {
    const ticks = sources.reduce((n, s) => Math.max(n, (s.actions || []).length), 0);
    for (let tick = 0; tick < ticks; tick++) {
      let maxPause = 0;
      const touchStarts = [];
      const touchMoves = [];
      const touchEnds = [];
      for (const source of sources) {
        const action = (source.actions || [])[tick];
        if (!action) continue;
        if (action.type === 'pause') {
          if ((action.duration ?? 0) > maxPause) maxPause = action.duration;
          continue;
        }
        if (source.type === 'pointer' && source.parameters?.pointerType === 'touch') {
          let t = touches.get(source.id);
          if (!t) touches.set(source.id, t = { id: nextTouchId++, x: 0, y: 0, down: false });
          if (action.type === 'pointerMove') {
            const pt = resolvePoint(action, t.x, t.y);
            t.x = pt.x;
            t.y = pt.y;
            if (t.down) touchMoves.push({ id: t.id, x: Math.round(t.x), y: Math.round(t.y) });
          } else if (action.type === 'pointerDown') {
            t.down = true;
            touchStarts.push({ id: t.id, x: Math.round(t.x), y: Math.round(t.y) });
          } else if (action.type === 'pointerUp') {
            if (t.down) {
              t.down = false;
              touchEnds.push({ id: t.id, x: Math.round(t.x), y: Math.round(t.y) });
            }
          }
          continue;
        }
        state.pen = source.parameters?.pointerType === 'pen';
        await runAction(source, action);
      }
      if (touchStarts.length) {
        await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: touchStarts });
      }
      if (touchMoves.length) {
        await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: touchMoves });
      }
      if (touchEnds.length) {
        await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: touchEnds });
      }
      if (maxPause > 0) await new Promise(r => setTimeout(r, Math.min(maxPause, 200)));
    }
  }

  async function perform(item) {
    const args = item.args || {};
    switch (item.action) {
      case 'click':
        return click(Number(args.x ?? 0), Number(args.y ?? 0));
      case 'send_keys':
        return sendKeys(args.keys ?? '');
      case 'action_sequence':
        return runActions(Array.isArray(args.actions) ? args.actions : []);
      default:
        throw new Error('Unsupported testdriver action: ' + item.action);
    }
  }

  async function drain() {
    if (disposed) return;
    if (draining) {
      pendingWake = true;
      await draining;
      return;
    }
    let finish;
    draining = new Promise(resolve => { finish = resolve; });
    try {
      do {
        pendingWake = false;
        if (disposed) break;
        let items = [];
        try {
          const reply = await session.send('Runtime.evaluate', {
            expression: DRAIN_EXPRESSION,
            returnByValue: true,
          });
          const raw = reply?.result?.value;
          if (typeof raw === 'string' && raw !== '[]') items = JSON.parse(raw);
        } catch (err) {
          if (isTransientContextError(err)) break;
          throw err;
        }
        for (const item of items) {
          if (disposed) break;
          let error = null;
          let result;
          try {
            result = await perform(item);
            executed += 1;
          } catch (err) {
            error = `testdriver ${item.action} failed: ${String((err && err.message) || err).slice(0, 300)}`;
          }
          try {
            await session.send('Runtime.evaluate', {
              expression: settleExpression(item.id, error, result),
              returnByValue: true,
            });
          } catch (err) {
            if (!isTransientContextError(err)) throw err;
          }
        }
      } while (pendingWake && !disposed);
    } finally {
      draining = null;
      finish();
    }
  }

  const onBinding = ({ name }) => {
    if (name === TESTDRIVER_BINDING_NAME) {
      void drain().catch(() => {});
    }
  };
  session.on('Runtime.bindingCalled', onBinding);

  async function dispose() {
    disposed = true;
    session.off('Runtime.bindingCalled', onBinding);
    if (draining) await draining.catch(() => {});
    await session.detach().catch(() => {});
  }

  return {
    drain,
    dispose,
    get executed() { return executed; },
  };
}
