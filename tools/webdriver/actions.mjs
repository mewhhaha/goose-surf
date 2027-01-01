// Perform Actions: reads the ticks of each input source, then plays them.
// https://w3c.github.io/webdriver/#actions
import { WebDriverError, invalid } from './errors.mjs';
import { MODIFIERS, describe, graphemes, writes } from './keys.mjs';

const ELEMENT = 'element-6066-11e4-a52e-4f735466cecf';
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const integer = (value, name, min = Number.MIN_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER) => {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw invalid(`${name} is not an integer in its range`);
  return value;
};
const number = (value, name, min = -Infinity, max = Infinity) => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) throw invalid(`${name} is not a number in its range`);
  return value;
};
const optional = (it, name, read, ...range) => it[name] === undefined ? undefined : read(it[name], name, ...range);
// What the dialects do differently: how they refer to an element that a place
// is counted from, how exact the size of a contact is, and whether a pen is
// noticed before it touches anything.
const classic = { reference: value => value[ELEMENT], size: number, hovers: true };
export const bidi = { reference: value => value.type === 'element' ? value.element?.sharedId : undefined, size: integer, hovers: false };
const origin = (it, others, { reference }) => {
  const value = it.origin === undefined ? 'viewport' : it.origin;
  if (others.includes(value)) return value;
  const element = isObject(value) ? reference(value) : undefined;
  if (typeof element === 'string') return { element };
  throw invalid('origin is not a place to count from');
};
const degrees = angle => angle * 180 / Math.PI;
// The tilts of a pen that is at an altitude and an azimuth.
const tilts = (altitude, azimuth) => {
  if (altitude === 0) {
    const x = Math.cos(azimuth), y = Math.sin(azimuth), side = v => Math.abs(v) < 1e-9 ? 0 : Math.sign(v) * 90;
    return { tiltX: side(x), tiltY: side(y) };
  }
  const slope = Math.tan(altitude);
  return { tiltX: degrees(Math.atan(Math.cos(azimuth) / slope)), tiltY: degrees(Math.atan(Math.sin(azimuth) / slope)) };
};
const contact = (it, { size }) => {
  const result = {};
  for (const [name, read, ...range] of [['width', size, 0], ['height', size, 0], ['pressure', number, 0, 1], ['tangentialPressure', number, -1, 1],
    ['tiltX', integer, -90, 90], ['tiltY', integer, -90, 90], ['twist', integer, 0, 359], ['altitudeAngle', number, 0, Math.PI / 2], ['azimuthAngle', number, 0, Math.PI * 2]]) {
    const value = optional(it, name, read, ...range);
    if (value !== undefined) result[name] = value;
  }
  const { altitudeAngle, azimuthAngle, ...rest } = result;
  if (altitudeAngle !== undefined || azimuthAngle !== undefined) {
    if (rest.tiltX !== undefined || rest.tiltY !== undefined) throw invalid('an action has both tilts and angles');
    Object.assign(rest, tilts(altitudeAngle ?? Math.PI / 2, azimuthAngle ?? 0));
  }
  return rest;
};

const READERS = {
  none: {},
  key: {
    keyDown: keyAction, keyUp: keyAction,
  },
  pointer: {
    pointerDown: (it, dialect) => ({ button: integer(it.button, 'button', 0), ...contact(it, dialect) }),
    pointerUp: (it, dialect) => ({ button: integer(it.button, 'button', 0), ...contact(it, dialect) }),
    pointerMove: (it, dialect) => ({
      duration: optional(it, 'duration', integer, 0), origin: origin(it, ['viewport', 'pointer'], dialect),
      x: number(it.x, 'x'), y: number(it.y, 'y'), ...contact(it, dialect),
    }),
    pointerCancel: () => ({}),
  },
  wheel: {
    scroll: (it, dialect) => ({
      duration: optional(it, 'duration', integer, 0), origin: origin(it, ['viewport'], dialect),
      x: integer(it.x, 'x'), y: integer(it.y, 'y'), deltaX: integer(it.deltaX, 'deltaX'), deltaY: integer(it.deltaY, 'deltaY'),
    }),
  },
};
function keyAction(it) {
  if (typeof it.value !== 'string' || graphemes(it.value).length !== 1) throw invalid('the value of a key action is not one character');
  return { value: it.value };
}

// The state of a window's input sources, from one command to the next.
export class InputState {
  sources = new Map();
  cancel = [];
  // Reads all of the sequences before anything happens.
  read(sequences, dialect = classic) {
    if (!Array.isArray(sequences)) throw invalid('actions is not a list');
    const ticks = [], added = new Map();
    for (const sequence of sequences) {
      if (!isObject(sequence)) throw invalid('an action sequence is not an object');
      const { type, id, actions, parameters } = sequence;
      if (typeof type !== 'string' || !Object.hasOwn(READERS, type)) throw invalid('the type of an action sequence is not an input source type');
      if (typeof id !== 'string') throw invalid('the id of an action sequence is not a string');
      let pointerType = 'mouse';
      if (type === 'pointer' && parameters !== undefined) {
        if (!isObject(parameters)) throw invalid('the parameters of a pointer are not an object');
        if (parameters.pointerType !== undefined) pointerType = parameters.pointerType;
        if (!['mouse', 'pen', 'touch'].includes(pointerType)) throw invalid('pointerType is not a pointer type');
      }
      const source = this.sources.get(id) ?? added.get(id) ?? { id, type, pointerType, pressed: new Set(), x: 0, y: 0 };
      if (source.type !== type || type === 'pointer' && source.pointerType !== pointerType) throw invalid(`the input source ${id} has another type`);
      added.set(id, source);
      if (!Array.isArray(actions)) throw invalid('the actions of a sequence are not a list');
      actions.forEach((it, i) => {
        if (!isObject(it)) throw invalid('an action is not an object');
        let action;
        if (it.type === 'pause') action = { duration: optional(it, 'duration', integer, 0) };
        else if (typeof it.type === 'string' && Object.hasOwn(READERS[type], it.type)) action = READERS[type][it.type](it, dialect);
        else throw invalid(`a ${type} source has no such action`);
        (ticks[i] ??= []).push({ source, type: it.type, ...action });
      });
    }
    for (const [id, source] of added) this.sources.set(id, source);
    return ticks;
  }
  get modifiers() {
    let bits = 0;
    for (const source of this.sources.values()) if (source.type === 'key') for (const raw of source.pressed) bits |= MODIFIERS[describe(raw).key] ?? 0;
    return bits;
  }
}

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const FRAME_MS = 16;
const BUTTONS = ['left', 'middle', 'right', 'back', 'forward'], BITS = [1, 4, 2, 8, 16];

// Plays ticks to the page that a session is at.
export class Player {
  constructor(session, state, { hovers } = classic) { this.session = session; this.state = state; this.hovers = hovers; }
  async play(ticks) {
    // The clicks of two commands do not add up to a double click.
    for (const source of this.state.sources.values()) source.click = null;
    let { tab } = this.session;
    for (const tick of ticks.map(together)) {
      // What the ticks before did can have closed the window or the frame.
      ({ tab } = this.session);
      this.session.frame;
      if (tab.dialog) return;
      const length = Math.max(0, ...tick.map(action => action.duration ?? 0)), end = Date.now() + length, moves = [];
      for (const action of tick) {
        const done = this[action.type](action, length);
        if (length && /^(pointerMove|scroll)$/.test(action.type)) moves.push(done); else await done;
      }
      await Promise.all(moves);
      const rest = end - Date.now();
      if (rest > 0) await pause(rest);
    }
    // So can the last one, but nothing more is asked of it then.
    await tab.settle();
  }
  async release() {
    const undo = this.state.cancel.reverse();
    this.state.cancel = [];
    await this.play(undo.map(action => [action]));
  }
  pause() {}
  #send(method, params) { return this.session.tab.act(method, params); }

  async keyDown({ source, value }) {
    const { key, code, number: windowsVirtualKeyCode, location } = describe(value), again = source.pressed.has(value);
    source.pressed.add(value);
    if (!again) this.state.cancel.push({ source, type: 'keyUp', value });
    const { modifiers } = this.state, text = modifiers & 6 && key !== 'Enter' ? '' : writes(value, !!(modifiers & 8));
    const commands = modifiers === 2 && key.toLowerCase() === 'a' ? ['selectAll'] : [];
    await this.#send('Input.dispatchKeyEvent', {
      type: text ? 'keyDown' : 'rawKeyDown', key: text && text !== '\r' ? text : key, code, windowsVirtualKeyCode, location,
      isKeypad: location === 3, autoRepeat: again, modifiers, ...text && { text, unmodifiedText: text }, ...commands.length && { commands },
    });
  }
  async keyUp({ source, value }) {
    if (!source.pressed.delete(value)) return;
    this.state.cancel = this.state.cancel.filter(a => a.source !== source || a.value !== value);
    const { key, code, number: windowsVirtualKeyCode, location } = describe(value), { modifiers } = this.state;
    await this.#send('Input.dispatchKeyEvent', { type: 'keyUp', key: modifiers & 8 && /^[a-z]$/.test(key) ? key.toUpperCase() : key, code, windowsVirtualKeyCode, location, isKeypad: location === 3, modifiers });
  }

  // Where an action is, in the viewport of the whole page.
  async #place({ source, origin: from, x, y }) {
    const { session } = this, tab = session.tab, frame = session.frame, offset = await tab.offset(frame);
    let at = { x, y };
    // A pointer that has not been anywhere is at the corner of the document.
    if (from === 'pointer') at = source.moved ? { x: source.x - offset.x + x, y: source.y - offset.y + y } : { x, y };
    else if (from.element) {
      const centre = await session.ask('centre', { element: from.element });
      if (!centre) throw new WebDriverError('move target out of bounds', 'the element has no place in the page');
      at = { x: centre.x + x, y: centre.y + y };
    }
    const size = await tab.ask(frame, 'size');
    if (at.x < 0 || at.y < 0 || at.x > size.width || at.y > size.height) throw new WebDriverError('move target out of bounds', `(${at.x}, ${at.y}) is outside the viewport of ${size.width} by ${size.height}`);
    return { x: at.x + offset.x, y: at.y + offset.y };
  }
  // What one or more fingers do at once.
  #touch(type, ...actions) {
    const touchPoints = actions.map(it => {
      const { x, y, touch } = it.source, radius = it.width !== undefined || it.height !== undefined ? { radiusX: (it.width ?? 1) / 2, radiusY: (it.height ?? 1) / 2 } : {};
      return { id: touch, x, y, ...radius, force: it.pressure ?? 0.5, ...pen(it) };
    });
    return this.#send('Input.dispatchTouchEvent', { type, modifiers: this.state.modifiers, touchPoints });
  }
  // Whether a source had the button down, which it now has no more.
  #lift(source, button) {
    if (!source.pressed.delete(button)) return false;
    this.state.cancel = this.state.cancel.filter(a => a.source !== source || a.button !== button);
    return true;
  }
  async touchesUp({ actions }) {
    const lifted = actions.filter(({ source, button }) => this.#lift(source, button));
    if (!lifted.length) return;
    await this.#touch('touchEnd', ...lifted);
    for (const { source } of lifted) source.touch = undefined;
  }
  #mouse(type, source, it, more) {
    const buttons = [...source.pressed].reduce((bits, b) => bits | BITS[b], 0);
    return this.#send('Input.dispatchMouseEvent', {
      type, x: source.x, y: source.y, modifiers: this.state.modifiers, buttons, pointerType: source.pointerType,
      ...source.pointerType === 'pen' && { force: it.pressure ?? (buttons ? 0.5 : 0), ...pen(it) }, ...more });
  }
  async pointerDown(it) {
    const { source, button } = it;
    if (source.pressed.has(button) || button >= BUTTONS.length) return;
    source.pressed.add(button);
    this.state.cancel.push({ source, type: 'pointerUp', button });
    if (source.pointerType === 'touch') { source.touch = this.#finger(); await this.#touch('touchStart', it); return; }
    const last = source.click, now = Date.now();
    const again = last && last.button === button && now - last.at < 500 && Math.abs(last.x - source.x) < 5 && Math.abs(last.y - source.y) < 5;
    source.click = { button, at: now, x: source.x, y: source.y, count: again ? last.count + 1 : 1 };
    await this.#mouse('mousePressed', source, it, { button: BUTTONS[button], clickCount: source.click.count });
  }
  async pointerUp(it) {
    const { source, button } = it;
    if (this.#lift(source, button)) await this.#mouse('mouseReleased', source, it, { button: BUTTONS[button], clickCount: source.click?.button === button ? source.click.count : 1 });
  }
  async pointerCancel(it) {
    const { source } = it;
    if (source.pointerType !== 'touch') throw new WebDriverError('unsupported operation', `a ${source.pointerType} pointer cannot be cancelled`);
    if (!this.#lift(source, 0)) return;
    await this.#touch('touchCancel', it);
    source.touch = undefined;
  }
  #finger() {
    const used = new Set([...this.state.sources.values()].map(s => s.touch));
    for (let i = 0; ; i++) if (!used.has(i)) return i;
  }
  async pointerMove(it, length) {
    const { source } = it, to = await this.#place(it), from = { x: source.x, y: source.y }, duration = it.duration ?? length, start = Date.now();
    for (let part = duration ? 0 : 1; ;) {
      if (duration) { await pause(Math.min(FRAME_MS, duration)); part = Math.min(1, (Date.now() - start) / duration); }
      const x = part === 1 ? to.x : from.x + (to.x - from.x) * part, y = part === 1 ? to.y : from.y + (to.y - from.y) * part;
      if (x !== source.x || y !== source.y) {
        source.x = x; source.y = y; source.moved = true;
        if (source.pointerType === 'pen' && !this.hovers && !source.pressed.size) return;
        if (source.pointerType !== 'touch') await this.#mouse('mouseMoved', source, it, { button: 'none' });
        else if (source.pressed.size) await this.#touch('touchMove', it);
      }
      if (part === 1 || this.session.tab.dialog) return;
    }
  }
  async scroll(it, length) {
    const { x, y } = await this.#place(it), duration = it.duration ?? length, start = Date.now();
    let doneX = 0, doneY = 0;
    for (let part = duration ? 0 : 1; ;) {
      if (duration) { await pause(Math.min(FRAME_MS, duration)); part = Math.min(1, (Date.now() - start) / duration); }
      const deltaX = Math.round(it.deltaX * part) - doneX, deltaY = Math.round(it.deltaY * part) - doneY;
      if (deltaX || deltaY || part === 1 && !doneX && !doneY) {
        doneX += deltaX; doneY += deltaY;
        await this.#send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX, deltaY, modifiers: this.state.modifiers });
      }
      if (part === 1 || this.session.tab.dialog) return;
    }
  }
}
// The fingers that go up in the same tick go up at once.
const together = tick => {
  const up = tick.filter(({ type, source }) => type === 'pointerUp' && source.pointerType === 'touch');
  return up.length ? [...tick.filter(action => !up.includes(action)), { type: 'touchesUp', actions: up }] : tick;
};
const pen = ({ tiltX, tiltY, twist, tangentialPressure }) => Object.fromEntries(Object.entries({ tiltX, tiltY, twist, tangentialPressure }).filter(([, v]) => v !== undefined));
