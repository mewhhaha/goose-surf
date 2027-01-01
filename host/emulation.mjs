// What a controller makes pages believe: where they are, their language, their time zone,
// their screen and how it is turned, their user agent and touch points, what the user has
// allowed and whether the user wants Global Privacy Control. Documents and workers get it all
// as one plain object, when they start (opts.emulated) and at each change (the hook 'emulate').
// The platform reads it as K.emulated.

import { answer } from './encoding.mjs';

// The protocol's names for permissions, and the web's.
const PERMISSION_NAMES = {
  audioCapture:['microphone'], videoCapture:['camera'], clipboardReadWrite:['clipboard-read'], clipboardSanitizedWrite:['clipboard-write'],
  durableStorage:['persistent-storage'], sensors:['accelerometer', 'ambient-light-sensor', 'gyroscope', 'magnetometer'],
  midiSysex:['midi'], wakeLockScreen:['screen-wake-lock'], wakeLockSystem:['system-wake-lock'],
};
const webNames = name => PERMISSION_NAMES[name] ?? [name.replace(/[A-Z]/g, c => '-' + c.toLowerCase())];
const TURNED = { portraitPrimary:'portrait-primary', portraitSecondary:'portrait-secondary', landscapePrimary:'landscape-primary', landscapeSecondary:'landscape-secondary' };
const invalid = message => Object.assign(new Error(message), { code:-32602 });
const within = (value, low = -Infinity, high = Infinity) => value === undefined || typeof value === 'number' && value >= low && value <= high;

// The permissions of one browser context. A grant refuses all that it doesn't name.
export class PermissionGrants {
  #origins = new Map(); // origin, or '' for all -> { states, other }
  #of(origin) {
    const key = origin ? new URL(origin).origin : '';
    if (!this.#origins.has(key)) this.#origins.set(key, { states:{}, other:undefined });
    return this.#origins.get(key);
  }
  grant(origin, permissions) {
    if (!Array.isArray(permissions) || permissions.some(p => typeof p !== 'string')) throw invalid('Invalid permissions');
    const entry = this.#of(origin);
    entry.states = Object.fromEntries(permissions.flatMap(webNames).map(name => [name, 'granted']));
    entry.other = 'denied';
  }
  set(origin, permission, setting) {
    if (typeof permission?.name !== 'string' || !['granted', 'denied', 'prompt'].includes(setting)) throw invalid('Invalid permission');
    this.#of(origin).states[permission.name] = setting;
  }
  reset() { this.#origins.clear(); }
  // What a document of this origin sees: the state of each permission named, and of the others.
  for(origin) {
    const all = this.#origins.get(''), own = this.#origins.get(origin);
    if (!all && !own) return undefined;
    return { states:own?.other ? own.states : { ...all?.states, ...own?.states }, other:own?.other ?? all?.other };
  }
}

// The settings of one page.
export class Emulation {
  #page;
  #values = {};
  constructor(page) { this.#page = page; }
  get acceptLanguage() { return this.#values.acceptLanguage || 'en-US,en;q=0.9'; }
  for(origin) {
    const permissions = this.#page.context.permissions.for(origin), { gpc } = this.#page;
    return permissions || gpc ? { ...this.#values, ...permissions && { permissions }, ...gpc && { gpc } } : this.#values;
  }
  // Takes a command and returns its answer, or undefined if it's none of these.
  async handle(method, p) {
    switch (method) {
      case 'Emulation.setLocaleOverride': {
        const locale = p.locale ? String(p.locale).replaceAll('_', '-') : undefined;
        if (locale && !await this.#knows({ method:'getCanonicalLocales', locales:[locale] })) throw invalid('Invalid locale name');
        return this.#set({ locale });
      }
      case 'Emulation.setTimezoneOverride': {
        const timezone = p.timezoneId || undefined;
        if (timezone && !await this.#knows({ method:'validateTimeZone', args:[timezone] })) throw invalid('Invalid timezone');
        return this.#set({ timezone });
      }
      // No coordinates: the position can't be found.
      case 'Emulation.setGeolocationOverride': {
        const { latitude, longitude, accuracy, altitude, altitudeAccuracy, heading, speed } = p;
        if (latitude === undefined && longitude === undefined && accuracy === undefined) return this.#set({ geolocation:null });
        if (latitude === undefined || longitude === undefined || accuracy === undefined || !within(latitude, -90, 90) || !within(longitude, -180, 180) || !within(accuracy, 0) ||
          !within(altitude) || !within(altitudeAccuracy, 0) || !within(heading, 0, 360) || !within(speed, 0)) throw invalid('Invalid geolocation');
        return this.#set({ geolocation:{ latitude, longitude, accuracy, altitude, altitudeAccuracy, heading, speed } });
      }
      case 'Emulation.clearGeolocationOverride': return this.#set({ geolocation:undefined });
    }
  }
  setUserAgent(userAgent, language) { return this.#set({ userAgent, acceptLanguage:language || undefined }); }
  setTouch(touch) { return this.#set({ touch }); }
  get screen() { return this.#values.screen; }
  setScreen(p) {
    const { screenWidth:width, screenHeight:height, positionX:x, positionY:y, screenOrientation:turned } = p;
    if (turned && (!Object.hasOwn(TURNED, turned.type) || !within(turned.angle, 0, 359))) throw invalid('Invalid screen orientation');
    return this.#set({ orientation:turned ? { type:TURNED[turned.type], angle:turned.angle ?? 0 } : undefined, screen:width > 0 && height > 0 ? { width, height } : undefined, place:x || y ? { x:x || 0, y:y || 0 } : undefined });
  }
  // The host's locale data knows which names are real.
  async #knows(question) {
    try {
      const known = await answer(this.#page.network, this.#page.main, { what:'intl', cls:'Intl', ...question });
      return !!known && !known.error;
    } catch { return false; }
  }
  async #set(changes) {
    const next = { ...this.#values, ...changes };
    for (const k in next) if (next[k] === undefined) delete next[k];
    if (JSON.stringify(next) === JSON.stringify(this.#values)) return {};
    this.#values = next;
    await this.tell();
    return {};
  }
  // Tells the page's documents and workers.
  async tell() {
    const told = [];
    for (const f of this.#page.main.tree()) {
      if (f.engine?.isLazy) f.engine.updateLazy(c => { c.opts.emulated = this.for(f.origin); c.opts.userAgent = this.#page.userAgent; c.opts.touch = this.#page.touch; });
      else if (f.base) told.push(f.hook('emulate', this.for(f.origin)));
      for (const w of f.workers.values()) for (const n of w.allWorkers()) told.push(n.emulate(this.for(n.origin)));
    }
    await Promise.all([...told.map(t => t.catch(() => {})), this.tellKept()]);
  }
  // Tells the workers that outlive a document of the page.
  async tellKept() {
    const { context } = this.#page, told = [];
    for (const kept of [context.shared, context.services]) for (const w of kept?.workersOf(this.#page) ?? []) for (const n of w.allWorkers()) told.push(n.emulate(this.for(n.origin)));
    await Promise.all(told.map(t => t.catch(() => {})));
  }
}
