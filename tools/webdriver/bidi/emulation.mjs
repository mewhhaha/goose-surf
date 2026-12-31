// The emulation module: what pages are to believe of where they run. Each of
// it can be set for all pages, for those of a user context or for one page,
// and the nearest counts.
// https://w3c.github.io/webdriver-bidi/#module-emulation
import { boolean, either, integer, invalid, list, maybe, nullable, number, object, one, places, string, unsigned, unsupported } from './protocol.mjs';

const words = (...values) => ({ read: one(...values) });
const count = { read: unsigned };
const HOVER = words('none', 'hover'), POINTER = words('none', 'coarse', 'fine'), GAMUT = words('srgb', 'p3', 'rec2020'), RANGE = words('standard', 'high');
const REDUCE = words('reduce', 'no-preference'), SEGMENTS = { read: integer(1) };
// https://drafts.csswg.org/mediaqueries-5/
const FEATURES = {
  'any-hover': HOVER, 'any-pointer': POINTER, color: count, 'color-gamut': GAMUT, 'color-index': count,
  'display-mode': words('fullscreen', 'standalone', 'minimal-ui', 'browser', 'picture-in-picture', 'window-controls-overlay'), 'dynamic-range': RANGE,
  'environment-blending': words('opaque', 'additive', 'subtractive'), 'forced-colors': words('none', 'active'), grid: { read: integer(0, 1) },
  'horizontal-viewport-segments': SEGMENTS, hover: HOVER, 'inverted-colors': words('none', 'inverted'), monochrome: count, 'nav-controls': words('none', 'back'),
  'overflow-block': words('none', 'scroll', 'paged'), 'overflow-inline': words('none', 'scroll'), pointer: POINTER, 'prefers-color-scheme': words('light', 'dark'),
  'prefers-contrast': words('no-preference', 'less', 'more', 'custom'), 'prefers-reduced-data': REDUCE, 'prefers-reduced-motion': REDUCE,
  'prefers-reduced-transparency': REDUCE, scan: words('interlace', 'progressive'), scripting: words('none', 'initial-only', 'enabled'), update: words('none', 'slow', 'fast'),
  'vertical-viewport-segments': SEGMENTS, 'video-color-gamut': GAMUT, 'video-dynamic-range': RANGE,
};
const features = (value, name) => {
  const given = object({})(value, name) && Object.entries(value);
  for (const [feature] of given) if (!Object.hasOwn(FEATURES, feature)) throw invalid(`${feature} is not a media feature that can be set`);
  return Object.fromEntries(given.map(([feature, to]) => [feature, nullable(FEATURES[feature].read)(to, `${name}.${feature}`)]));
};
const locale = (value, name) => {
  try { if (Intl.getCanonicalLocales(string(value, name)).length) return value; } catch {}
  throw invalid(`${name} is not a language tag`);
};
const timezone = (value, name) => {
  // An offset, as Temporal has it, or a name.
  if (!/^[+-]([01]\d|2[0-3])(:?[0-5]\d)?$/.test(string(value, name))) try { new Intl.DateTimeFormat('en', { timeZone: value }); } catch { throw invalid(`${name} is not a time zone`); }
  return value;
};

const agent = (tab, value) => tab.send('Emulation.setUserAgentOverride', { userAgent: value('userAgent') ?? '', ...value('locale') && { acceptLanguage: value('locale') } });
const resize = tab => tab.session.resize(tab);
// How a page is told of each: tab, what counts for it now, and that of others.
const TELL = {
  features: (tab, value) => tab.send('Emulation.setEmulatedMedia', { features: Object.entries(value ?? {}).map(([name, it]) => ({ name, value: String(it) })) }),
  geolocation: (tab, value) => value ? tab.send('Emulation.setGeolocationOverride', value.error ? {} : value) : tab.send('Emulation.clearGeolocationOverride'),
  locale: async (tab, value, all) => { await tab.send('Emulation.setLocaleOverride', { locale: value ?? '' }); await agent(tab, all); },
  network: (tab, value) => tab.send('Network.emulateNetworkConditions', { offline: !!value, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }),
  orientation: (tab, value) => { tab.orientation = value && { type: value.type.replace(/-(.)/, (all, c) => c.toUpperCase()), angle: turned(value) }; return resize(tab); },
  screen: (tab, value) => { tab.screen = value; return resize(tab); },
  scripting: (tab, value) => tab.send('Emulation.setScriptExecutionDisabled', { value: value === false }),
  timezone: (tab, value) => tab.send('Emulation.setTimezoneOverride', { timezoneId: value ?? '' }),
  touch: (tab, value) => tab.send('Emulation.setTouchEmulationEnabled', { enabled: !!value, maxTouchPoints: value || 1 }),
  userAgent: (tab, value, all) => agent(tab, all),
};
// https://www.w3.org/TR/screen-orientation/#dfn-screen-orientation-values-lists
const turned = ({ natural, type }) => 90 * (natural === 'portrait'
  ? ['portrait-primary', 'landscape-primary', 'portrait-secondary', 'landscape-secondary']
  : ['landscape-primary', 'portrait-primary', 'landscape-secondary', 'portrait-secondary']).indexOf(type);

export class EmulationModule {
  #everywhere = new Map(); // what -> value
  #userContexts = new Map(); // the same, of each
  #tabs = new WeakMap();
  constructor(bidi) { this.bidi = bidi; }
  #value(tab, what) {
    for (const at of [this.#tabs.get(tab), this.#userContexts.get(tab.userContext), this.#everywhere]) if (at?.has(what)) return at.get(what);
  }
  #tell(tab, what) { return TELL[what](tab, this.#value(tab, what), other => this.#value(tab, other)); }
  // A page gets all of it before its first document.
  prepare(tab) {
    const set = Object.keys(TELL).filter(what => this.#value(tab, what) !== undefined);
    return Promise.all(set.map(what => this.#tell(tab, what)));
  }
  // change says what a scope has from what it had. Undefined takes it away.
  async set(what, { contexts, userContexts }, change) {
    const tabs = contexts?.map(id => this.bidi.top(id));
    for (const id of userContexts ?? []) this.bidi.browser.userContext(id);
    const own = (all, key) => { if (!all.has(key)) all.set(key, new Map()); return all.get(key); };
    for (const at of tabs?.map(tab => own(this.#tabs, tab)) ?? userContexts?.map(id => own(this.#userContexts, id)) ?? [this.#everywhere]) {
      const value = change(at.get(what));
      if (value === undefined) at.delete(what); else at.set(what, value);
    }
    await Promise.all((tabs ?? this.bidi.tabs.filter(tab => !userContexts || userContexts.includes(tab.userContext))).map(tab => this.#tell(tab, what)));
  }
}

const heading = (value, name) => { if (value === 360) throw invalid(`${name} is not less than 360`); return number(0, 360)(value, name); };
const latitude = number(-90, 90), longitude = number(-180, 180), positive = number(0);
const coordinates = object({
  latitude, longitude, accuracy: maybe(positive, 1), altitude: maybe(nullable(number())), altitudeAccuracy: maybe(nullable(positive)),
  heading: maybe(nullable(heading)), speed: maybe(nullable(positive)),
});
const LISTS = ['portrait-primary', 'portrait-secondary', 'landscape-primary', 'landscape-secondary'];

const check = (params, everywhere) => {
  const { contexts, userContexts } = either(params);
  if (!everywhere && !contexts && !userContexts) throw invalid('neither contexts nor userContexts are given');
};
// A command that sets one thing, or takes it back with null.
const setting = (key, read, what, { everywhere = false, change } = {}) => ({
  params: { [key]: nullable(read), ...places },
  run: (bidi, params) => {
    check(params, everywhere);
    const value = params[key];
    return bidi.emulation.set(what, params, had => value === null ? undefined : change ? change(had, value) : value);
  },
});
// One whose only value is what this browser does anyway.
const fixed = (key, read, own, why) => ({
  params: { [key]: nullable(read), ...places },
  run: (bidi, params) => {
    check(params, true);
    for (const id of params.contexts ?? []) bidi.top(id);
    for (const id of params.userContexts ?? []) bidi.browser.userContext(id);
    if (params[key] !== null && params[key] !== own) throw unsupported(why);
  },
});
// https://w3c.github.io/permissions-registry/
const PERMISSIONS = one('accelerometer', 'ambient-light-sensor', 'background-fetch', 'background-sync', 'bluetooth', 'camera', 'captured-surface-control', 'clipboard-read',
  'clipboard-write', 'display-capture', 'geolocation', 'gyroscope', 'idle-detection', 'keyboard-lock', 'local-fonts', 'magnetometer', 'microphone', 'midi', 'nfc',
  'notifications', 'payment-handler', 'periodic-background-sync', 'persistent-storage', 'pointer-lock', 'push', 'screen-wake-lock', 'speaker-selection', 'storage-access',
  'system-wake-lock', 'top-level-storage-access', 'window-management');
const brands = maybe(list(object({ brand: string, version: string })));
const hints = object({
  architecture: maybe(string), bitness: maybe(string), brands, formFactors: maybe(list(string)), fullVersionList: brands, mobile: maybe(boolean), model: maybe(string),
  platform: maybe(string), platformVersion: maybe(string), wow64: maybe(boolean),
});
export default {
  'emulation.setForcedColorsModeThemeOverride': fixed('theme', one('light', 'dark'), null, 'this browser has no forced colors'),
  'emulation.setGeolocationOverride': {
    params: { coordinates: maybe(nullable(coordinates)), error: maybe(object({ type: one('positionUnavailable') })), ...places },
    run: (bidi, params) => {
      check(params);
      const { coordinates: at, error } = params;
      if ((at === undefined) === (error === undefined)) throw invalid('either coordinates or an error is to be given');
      if (at && at.altitudeAccuracy != null && at.altitude == null) throw invalid('altitudeAccuracy needs an altitude');
      const value = error ? { error } : at && Object.fromEntries(Object.entries(at).filter(([, it]) => it !== null && it !== undefined));
      return bidi.emulation.set('geolocation', params, () => value ?? undefined);
    },
  },
  'emulation.setLocaleOverride': setting('locale', locale, 'locale'),
  'emulation.setMediaFeaturesOverride': setting('features', features, 'features', {
    everywhere: true,
    change: (had, value) => {
      const all = Object.entries({ ...had, ...value }).filter(([, it]) => it !== null);
      return all.length ? Object.fromEntries(all) : undefined;
    },
  }),
  'emulation.setNetworkConditions': setting('networkConditions', object({ type: one('offline') }), 'network', { everywhere: true }),
  'emulation.setScreenOrientationOverride': setting('screenOrientation', object({ natural: one('portrait', 'landscape'), type: one(...LISTS) }), 'orientation'),
  'emulation.setScreenSettingsOverride': setting('screenArea', object({ width: unsigned, height: unsigned }), 'screen'),
  'emulation.setScriptingEnabled': setting('enabled', one(false), 'scripting'),
  'emulation.setScrollbarTypeOverride': fixed('scrollbarType', one('classic', 'overlay'), 'overlay', 'the scrollbars of this browser take no place in a page'),
  'emulation.setTextLayoutModeOverride': fixed('textLayoutMode', one('mobile', 'desktop'), 'desktop', 'this browser has no layout of text for small screens'),
  'emulation.setTimezoneOverride': setting('timezone', timezone, 'timezone'),
  'emulation.setTouchOverride': setting('maxTouchPoints', integer(1), 'touch', { everywhere: true }),
  'emulation.setUserAgentOverride': setting('userAgent', string, 'userAgent', { everywhere: true }),
  'emulation.setViewportMetaOverride': fixed('viewportMeta', one(true), null, 'this browser does not lay a page out by its viewport <meta>'),
  'userAgentClientHints.setClientHintsOverride': fixed('clientHints', hints, null, 'this browser sends no client hints'),
  'permissions.setPermission': {
    params: { descriptor: object({ name: PERMISSIONS }), state: one('granted', 'denied', 'prompt'), origin: string, embeddedOrigin: maybe(string), userContext: maybe(string, 'default') },
    run: async (bidi, { descriptor, state, origin, embeddedOrigin, userContext }) => {
      const { id: browserContextId } = bidi.browser.userContext(userContext);
      const at = embeddedOrigin ?? origin;
      // No page has such an origin.
      if (!URL.canParse(at) || new URL(at).origin === 'null') return;
      try { await bidi.session.cdp.send('Browser.setPermission', { browserContextId, origin: new URL(at).origin, permission: descriptor, setting: state }); }
      catch (error) { throw invalid(`the permission ${descriptor.name} cannot be set: ${error.message}`); }
    },
  },
};
