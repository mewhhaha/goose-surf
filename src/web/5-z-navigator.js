// What a browser tells a page of itself and the machine it runs on, and the
// services pages look for: storage, locks, task scheduling, permissions.
const NAV = new WeakMap(); // an object's own state
const navMade = (C, state, base) => { const o = base || Object.create(C.prototype); NAV.set(o, state || {}); return o; };
const navOwn = (o, C) => { const s = NAV.get(o); if (!s || !(o instanceof C)) throw new TypeError('Illegal invocation'); return s; };
const navIs = (o, C) => !!(NAV.get(o) && o instanceof C);
const chromeVersion = () => (/(?:Headless)?Chrome\/([\d.]+)/.exec(G.navigator.userAgent) || [, '151.0.0.0'])[1];

// -- the network
class NetworkInformation extends EventTarget {
  constructor() { illegal(); }
  get effectiveType() { navOwn(this, NetworkInformation); return '4g'; }
  get rtt() { navOwn(this, NetworkInformation); return 0; }
  get downlink() { navOwn(this, NetworkInformation); return 10; }
  get saveData() { navOwn(this, NetworkInformation); return false; }
}
tag(NetworkInformation, 'NetworkInformation');
onHandlers(NetworkInformation.prototype, ['change']);

// -- plugins: this browser has none
class PluginArray {
  constructor() { illegal(); }
  get length() { navOwn(this, PluginArray); return 0; }
  item(index) { navOwn(this, PluginArray); need(1, arguments, "'item' on 'PluginArray'"); toLong(index); return null; }
  namedItem(name) { navOwn(this, PluginArray); need(1, arguments, "'namedItem' on 'PluginArray'"); str(name); return null; }
  refresh() { navOwn(this, PluginArray); }
}
class MimeTypeArray {
  constructor() { illegal(); }
  get length() { navOwn(this, MimeTypeArray); return 0; }
  item(index) { navOwn(this, MimeTypeArray); need(1, arguments, "'item' on 'MimeTypeArray'"); toLong(index); return null; }
  namedItem(name) { navOwn(this, MimeTypeArray); need(1, arguments, "'namedItem' on 'MimeTypeArray'"); str(name); return null; }
}
class Plugin {
  constructor() { illegal(); }
  get name() { illegal(); } get filename() { illegal(); } get description() { illegal(); } get length() { illegal(); }
  item(index) { illegal(); }
  namedItem(name) { illegal(); }
}
class MimeType {
  constructor() { illegal(); }
  get type() { illegal(); } get suffixes() { illegal(); } get description() { illegal(); } get enabledPlugin() { illegal(); }
}
for (const [c, name] of [[PluginArray, 'PluginArray'], [MimeTypeArray, 'MimeTypeArray'], [Plugin, 'Plugin'], [MimeType, 'MimeType']]) {
  tag(c, name);
  if (c !== MimeType) Object.defineProperty(c.prototype, Symbol.iterator, { value: Array.prototype.values, writable: true, configurable: true });
}
// The bar at the top of an installed app's window, which pages never get here.
class WindowControlsOverlay extends EventTarget {
  constructor() { illegal(); }
  get visible() { navOwn(this, WindowControlsOverlay); return false; }
  getTitlebarAreaRect() { navOwn(this, WindowControlsOverlay); return new DOMRect(0, 0, 0, 0); }
}
tag(WindowControlsOverlay, 'WindowControlsOverlay');
onHandlers(WindowControlsOverlay.prototype, ['geometrychange']);

// -- the browser, as client hints have it
class NavigatorUAData {
  constructor() { illegal(); }
  get brands() { navOwn(this, NavigatorUAData); return uaBrands(false); }
  get mobile() { navOwn(this, NavigatorUAData); return !!K.mobile; }
  get platform() { navOwn(this, NavigatorUAData); return 'Linux'; }
  getHighEntropyValues(hints) {
    navOwn(this, NavigatorUAData);
    const want = new Set([...(hints || [])].map(str));
    const all = { architecture: 'x86', bitness: '64', formFactors: [K.mobile ? 'Mobile' : 'Desktop'], fullVersionList: uaBrands(true), model: '', platformVersion: '', uaFullVersion: chromeVersion(), wow64: false };
    const r = { brands: uaBrands(false), mobile: !!K.mobile, platform: 'Linux' };
    for (const k of Object.keys(all)) if (want.has(k)) r[k] = all[k];
    return Promise.resolve(r);
  }
  toJSON() { navOwn(this, NavigatorUAData); return { brands: this.brands, mobile: this.mobile, platform: this.platform }; }
}
tag(NavigatorUAData, 'NavigatorUAData');
const uaBrands = full => {
  const v = chromeVersion(), major = v.split('.')[0];
  const head = /HeadlessChrome/.test(G.navigator.userAgent);
  return [{ brand: 'Chromium', version: full ? v : major }, { brand: head ? 'HeadlessChrome' : 'Google Chrome', version: full ? v : major }, { brand: 'Not)A;Brand', version: full ? '99.0.0.0' : '99' }];
};

// -- permissions: what the controller set (K.emulated.permissions). Nobody is there to answer a
// prompt, so a page that asks for what is undecided is refused.
const ALLOWED_UNASKED = new Set(['accelerometer', 'background-fetch', 'background-sync', 'clipboard-write', 'gyroscope', 'keyboard-lock', 'magnetometer', 'payment-handler', 'pointer-lock', 'screen-wake-lock', 'storage-access']);
const turnedDown = new Set(); // what this document was refused when it asked
const permissionState = K.permissionState = name => {
  if (name === 'push') name = 'notifications';
  const set = K.emulated.permissions, own = set?.states;
  const state = own && Object.hasOwn(own, name) ? own[name] : set?.other;
  // A top-level document has access to its storage unasked, and a frame has
  // to ask. Neither a grant of other permissions nor a refusal shows.
  if (name === 'storage-access' && (state || K.inFrame)) return own?.[name] === 'granted' ? 'granted' : 'prompt';
  if (state) return state;
  return turnedDown.has(name) ? 'denied' : ALLOWED_UNASKED.has(name) ? 'granted' : 'prompt';
};
K.refusePermission = name => { turnedDown.add(name); queueTask(permissionsChanged); };
// The status objects that someone listens to, with the state they last told.
const heardStatuses = new Map();
const hearStatus = status => {
  if (!listOf(status, 'change').length) heardStatuses.delete(status);
  else if (!heardStatuses.has(status)) heardStatuses.set(status, status.state);
};
const permissionsChanged = () => {
  for (const [status, before] of [...heardStatuses]) {
    if (!listOf(status, 'change').length) { heardStatuses.delete(status); continue; }
    const now = permissionState(navOwn(status, PermissionStatus).name);
    if (now === before) continue;
    heardStatuses.set(status, now);
    fireSimple(status, 'change');
  }
};
class PermissionStatus extends EventTarget {
  constructor() { illegal(); }
  get state() { return permissionState(navOwn(this, PermissionStatus).name); }
  get name() { return navOwn(this, PermissionStatus).name; }
  addEventListener(type, cb, opts) { navOwn(this, PermissionStatus); super.addEventListener(type, cb, opts); hearStatus(this); }
  removeEventListener(type, cb, opts) { navOwn(this, PermissionStatus); super.removeEventListener(type, cb, opts); hearStatus(this); }
}
tag(PermissionStatus, 'PermissionStatus');
onHandlers(PermissionStatus.prototype, ['change']);
{
  const { get, set } = Object.getOwnPropertyDescriptor(PermissionStatus.prototype, 'onchange');
  Object.defineProperty(PermissionStatus.prototype, 'onchange', { configurable: true, enumerable: true, get, set(v) { set.call(this, v); hearStatus(this); } });
}
const PERMISSIONS = new Set(['accelerometer', 'background-fetch', 'background-sync', 'camera', 'clipboard-read', 'clipboard-write', 'display-capture', 'geolocation', 'gyroscope', 'idle-detection', 'keyboard-lock', 'local-fonts', 'magnetometer', 'microphone', 'midi', 'notifications', 'payment-handler', 'persistent-storage', 'pointer-lock', 'push', 'screen-wake-lock', 'storage-access', 'top-level-storage-access', 'window-management', 'captured-surface-control', 'speaker-selection', 'web-app-installation', 'local-network-access', 'local-network', 'loopback-network']);
class Permissions {
  constructor() { illegal(); }
  query(desc) {
    // Convert the descriptor immediately. Receiver and conversion errors
    // reject the returned promise, including errors from the name getter.
    return new Promise(resolve => {
      navOwn(this, Permissions);
      if (desc === null || typeof desc !== 'object') throw new TypeError("Failed to execute 'query' on 'Permissions': parameter 1 is not of type 'object'.");
      const name = str(desc.name);
      if (!PERMISSIONS.has(name)) throw new TypeError(`Failed to execute 'query' on 'Permissions': Failed to read the 'name' property from 'PermissionDescriptor': The provided value '${name}' is not a valid enum value of type PermissionName.`);
      resolve(navMade(PermissionStatus, { name }, Object.setPrototypeOf(new EventTarget(), PermissionStatus.prototype)));
    });
  }
}
tag(Permissions, 'Permissions');

// -- the clipboard
class ClipboardItem {
  constructor(items, options) {
    if (items === null || typeof items !== 'object') throw new TypeError("Failed to construct 'ClipboardItem': The provided value is not of type '(record<DOMString, (Blob or DOMString or Promise<Blob or DOMString>)>)'.");
    const types = Object.keys(items);
    if (!types.length) throw new TypeError("Failed to construct 'ClipboardItem': Empty dictionary argument");
    NAV.set(this, { items: { ...items }, types, presentationStyle: (options && options.presentationStyle) || 'unspecified' });
  }
  get types() { return Object.freeze([...navOwn(this, ClipboardItem).types]); }
  get presentationStyle() { return navOwn(this, ClipboardItem).presentationStyle; }
  getType(type) {
    const s = navOwn(this, ClipboardItem);
    if (!(str(type) in s.items)) return Promise.reject(new DOMException('The type was not found', 'NotFoundError'));
    return Promise.resolve(s.items[type]).then(v => (isWebBlob(v) ? v : new Blob([str(v)], { type: str(type) })));
  }
  static supports(type) { return /^(text\/plain|text\/html|image\/png|image\/svg\+xml|web .+)$/.test(str(type)); }
}
tag(ClipboardItem, 'ClipboardItem');
class Clipboard extends EventTarget {
  constructor() { illegal(); }
  readText() { navOwn(this, Clipboard); return Promise.resolve(K.clipText()); }
  writeText(t) { navOwn(this, Clipboard); if (arguments.length < 1) return Promise.reject(new TypeError("Failed to execute 'writeText' on 'Clipboard': 1 argument required, but only 0 present.")); K.copied([['text/plain', str(t)]]); return Promise.resolve(); }
  read() { navOwn(this, Clipboard); return Promise.resolve(K.clipItems ? [...K.clipItems] : K.clip.length ? [new ClipboardItem(Object.fromEntries(K.clip.map(([type, text]) => [type, new Blob([text], { type })])))] : []); }
  write(items) {
    navOwn(this, Clipboard);
    const list = [...items];
    const texts = list.flatMap(i => ['text/plain', 'text/html'].filter(t => i.types.includes(t)).map(t => i.getType(t).then(b => b.text()).then(x => [t, x])));
    return Promise.all(texts).then(pairs => { K.copied(pairs); K.clipItems = list; });
  }
}
tag(Clipboard, 'Clipboard');
onHandlers(Clipboard.prototype, ['clipboardchange']);

// -- storage
class StorageManager {
  constructor() { illegal(); }
  estimate() { navOwn(this, StorageManager); return Promise.resolve({ quota: 299977904946, usage: 0, usageDetails: {} }); }
  persisted() { navOwn(this, StorageManager); return Promise.resolve(false); }
  persist() { navOwn(this, StorageManager); return Promise.resolve(false); }
  getDirectory() { return K.privateDirectory(this, StorageManager); }
}
tag(StorageManager, 'StorageManager');

// -- locks: held one at a time per name, in the order asked for
class Lock { constructor() { illegal(); } get name() { return navOwn(this, Lock).name; } get mode() { return navOwn(this, Lock).mode; } }
tag(Lock, 'Lock');
const locksHeld = [], locksWaiting = [];
const lockFree = (name, mode) => !locksHeld.some(l => l.name === name && (mode === 'exclusive' || l.mode === 'exclusive'));
const lockPump = () => {
  for (let i = 0; i < locksWaiting.length; i++) {
    const w = locksWaiting[i];
    if (!lockFree(w.name, w.mode) || locksWaiting.slice(0, i).some(x => x.name === w.name)) continue;
    locksWaiting.splice(i--, 1);
    locksGrant(w);
  }
};
const locksGrant = w => {
  const held = { name: w.name, mode: w.mode, clientId: 'page' };
  locksHeld.push(held);
  const lock = navMade(Lock, { name: w.name, mode: w.mode });
  Promise.resolve().then(() => w.cb(lock)).then(w.resolve, w.reject).finally(() => { locksHeld.splice(locksHeld.indexOf(held), 1); lockPump(); });
};
class LockManager {
  constructor() { illegal(); }
  request(name, options, cb) {
    navOwn(this, LockManager);
    if (typeof options === 'function') { cb = options; options = {}; }
    options = options || {};
    if (typeof cb !== 'function') return Promise.reject(new TypeError("Failed to execute 'request' on 'LockManager': The callback provided as parameter 2 is not a function."));
    name = str(name);
    if (name[0] === '-') return Promise.reject(new DOMException("Failed to execute 'request' on 'LockManager': Names cannot start with '-'.", 'NotSupportedError'));
    const mode = options.mode === 'shared' ? 'shared' : 'exclusive';
    return new Promise((resolve, reject) => {
      const w = { name, mode, cb, resolve, reject };
      if (options.signal && options.signal.aborted) return reject(options.signal.reason);
      if (options.steal) { for (let i = locksHeld.length - 1; i >= 0; i--) if (locksHeld[i].name === name) locksHeld.splice(i, 1); return locksGrant(w); }
      if (!lockFree(name, mode) || locksWaiting.some(x => x.name === name)) {
        if (options.ifAvailable) return Promise.resolve().then(() => cb(null)).then(resolve, reject);
        locksWaiting.push(w);
        if (options.signal) options.signal.addEventListener('abort', () => { const i = locksWaiting.indexOf(w); if (i >= 0) { locksWaiting.splice(i, 1); reject(options.signal.reason); } });
        return;
      }
      locksGrant(w);
    });
  }
  query() { navOwn(this, LockManager); const info = l => ({ name: l.name, mode: l.mode, clientId: 'page' }); return Promise.resolve({ held: locksHeld.map(info), pending: locksWaiting.map(info) }); }
}
tag(LockManager, 'LockManager');

// -- cameras and microphones: there are none
class MediaDevices extends EventTarget {
  constructor() { illegal(); }
  enumerateDevices() { navOwn(this, MediaDevices); return Promise.resolve([]); }
  getSupportedConstraints() { navOwn(this, MediaDevices); return { aspectRatio: true, autoGainControl: true, channelCount: true, deviceId: true, echoCancellation: true, facingMode: true, frameRate: true, groupId: true, height: true, latency: true, noiseSuppression: true, resizeMode: true, sampleRate: true, sampleSize: true, width: true }; }
  getUserMedia() { navOwn(this, MediaDevices); return Promise.reject(new DOMException('Requested device not found', 'NotFoundError')); }
  getDisplayMedia() { navOwn(this, MediaDevices); return Promise.reject(new DOMException('Permission denied', 'NotAllowedError')); }
}
tag(MediaDevices, 'MediaDevices');
onHandlers(MediaDevices.prototype, ['devicechange']);

class GeolocationPositionError {
  constructor() { illegal(); }
  get code() { return navOwn(this, GeolocationPositionError).code; }
  get message() { return navOwn(this, GeolocationPositionError).message; }
}
for (const [k, value] of [['PERMISSION_DENIED', 1], ['POSITION_UNAVAILABLE', 2], ['TIMEOUT', 3]]) {
  const d = { value, writable: false, enumerable: true, configurable: false };
  Object.defineProperty(GeolocationPositionError, k, d);
  Object.defineProperty(GeolocationPositionError.prototype, k, d);
}
tag(GeolocationPositionError, 'GeolocationPositionError');

class GeolocationCoordinates {
  constructor() { illegal(); }
  get accuracy() { return navOwn(this, GeolocationCoordinates).accuracy; }
  get latitude() { return navOwn(this, GeolocationCoordinates).latitude; }
  get longitude() { return navOwn(this, GeolocationCoordinates).longitude; }
  get altitude() { return navOwn(this, GeolocationCoordinates).altitude ?? null; }
  get altitudeAccuracy() { return navOwn(this, GeolocationCoordinates).altitudeAccuracy ?? null; }
  get heading() { return navOwn(this, GeolocationCoordinates).heading ?? null; }
  get speed() { return navOwn(this, GeolocationCoordinates).speed ?? null; }
  toJSON() {
    navOwn(this, GeolocationCoordinates);
    return { accuracy: this.accuracy, latitude: this.latitude, longitude: this.longitude, altitude: this.altitude, altitudeAccuracy: this.altitudeAccuracy, heading: this.heading, speed: this.speed };
  }
}
tag(GeolocationCoordinates, 'GeolocationCoordinates');

class GeolocationPosition {
  constructor() { illegal(); }
  get coords() { return navOwn(this, GeolocationPosition).coords; }
  get timestamp() { return navOwn(this, GeolocationPosition).timestamp; }
  toJSON() { navOwn(this, GeolocationPosition); return { timestamp: this.timestamp, coords: this.coords.toJSON() }; }
}
tag(GeolocationPosition, 'GeolocationPosition');

// Who waits for a position: a request once, a watch until it is cleared or refused.
const geoAsked = new Set();
let geoWatches = 0, geoLast = null;
const geoEnd = asked => { geoAsked.delete(asked); clearTimeout(asked.timer); };
const geoFail = (asked, code, message) => {
  if (!asked.watch || code === 1) geoEnd(asked);
  asked.fail?.(navMade(GeolocationPositionError, { code, message }));
};
const geoTell = (asked, place) => queueTask(() => {
  if (!geoAsked.has(asked)) return;
  if (permissionState('geolocation') !== 'granted') return geoFail(asked, 1, 'User denied Geolocation');
  const kept = !asked.watch && geoLast && Date.now() - geoLast.timestamp < asked.maximumAge;
  if (!kept && asked.timeout === 0) return geoFail(asked, 3, 'Timeout expired');
  // Without a place set there is nothing to find: it waits for one, or its time runs out.
  if (!kept && place === undefined) return;
  clearTimeout(asked.timer);
  if (!kept && place === null) return geoFail(asked, 2, '');
  if (!asked.watch) geoEnd(asked);
  if (!kept) geoLast = navMade(GeolocationPosition, { coords: navMade(GeolocationCoordinates, place), timestamp: Date.now() });
  asked.ok(geoLast);
});
const geoAsk = (method, ok, fail, options, watch) => {
  const what = `Failed to execute '${method}' on 'Geolocation'`;
  if (typeof ok !== 'function') throw new TypeError(what + ": parameter 1 is not of type 'Function'.");
  if (fail !== null && fail !== undefined && typeof fail !== 'function') throw new TypeError(what + ": parameter 2 is not of type 'Function'.");
  if (options !== null && options !== undefined && typeof options !== 'object' && typeof options !== 'function') throw new TypeError(what + ": The provided value is not of type 'PositionOptions'.");
  const { maximumAge = 0, timeout = Infinity } = options ?? {};
  const time = v => { v = Number(v); return v > 0 ? v : 0; };
  const asked = { ok, fail, watch, maximumAge: time(maximumAge), timeout: time(timeout), timer: 0 };
  geoAsked.add(asked);
  if (asked.timeout > 0 && asked.timeout < 2 ** 31) asked.timer = setTimeout(() => geoFail(asked, 3, 'Timeout expired'), asked.timeout);
  geoTell(asked, K.emulated.geolocation);
};
K.emulationWatchers.push((now, before) => {
  permissionsChanged();
  const moved = JSON.stringify(now.geolocation) !== JSON.stringify(before.geolocation);
  if (moved || permissionState('geolocation') !== 'granted') for (const asked of geoAsked) geoTell(asked, now.geolocation);
});
class Geolocation {
  constructor() { illegal(); }
  getCurrentPosition(ok, fail = null, options = {}) {
    navOwn(this, Geolocation);
    need(1, arguments, "'getCurrentPosition' on 'Geolocation'");
    geoAsk('getCurrentPosition', ok, fail, options, 0);
  }
  watchPosition(ok, fail = null, options = {}) {
    navOwn(this, Geolocation);
    need(1, arguments, "'watchPosition' on 'Geolocation'");
    geoAsk('watchPosition', ok, fail, options, geoWatches + 1);
    return ++geoWatches;
  }
  clearWatch(watchId) {
    navOwn(this, Geolocation);
    need(1, arguments, "'clearWatch' on 'Geolocation'");
    watchId = toLong(watchId);
    for (const asked of geoAsked) if (asked.watch && asked.watch === watchId) geoEnd(asked);
  }
}
tag(Geolocation, 'Geolocation');

const activationState = () => {
  const a = treeState.activation ??= { ever: false, at: 0, held: false, count: 0, told: 0 }, told = $.gestureAt();
  // A browser's controller can run code as if the user had asked for it.
  if (told > a.told) { a.told = a.at = told; a.ever = true; }
  return a;
};
K.recordActivation = () => { const a = activationState(); a.ever = a.held = true; a.at = Date.now(); a.count++; };
// What the user did themselves, not code that a controller ran for them, lets a page hold on once to what they close.
K.heldInput = () => !!activationState().held;
K.releaseInput = () => { activationState().held = false; };
K.inputCount = () => activationState().count;
K.consumeActivation = () => {
  const a = activationState();
  if (!a.ever || !a.at || Date.now() - a.at >= 5000) return false;
  a.at = 0;
  return true;
};
const activationLive = a => !!a.ever && !!a.at && Date.now() - a.at < 5000;
const activationSnapshot = () => {
  const a = activationState();
  return { hasBeenActive: !!a.ever, isActive: activationLive(a) };
};
K.everActive = () => !!activationState().ever;
K.userActive = () => activationLive(activationState());
class UserActivation {
  constructor() { illegal(); }
  get hasBeenActive() { return navOwn(this, UserActivation).hasBeenActive ?? !!activationState().ever; }
  get isActive() { return navOwn(this, UserActivation).isActive ?? activationLive(activationState()); }
}
tag(UserActivation, 'UserActivation');

class WakeLock { constructor() { illegal(); } request() { navOwn(this, WakeLock); return Promise.reject(new DOMException('Wake Lock permission request denied', 'NotAllowedError')); } }
tag(WakeLock, 'WakeLock');
// File playback uses the same optional decoders as HTMLMediaElement.
// A WebCodecs encoder alone does not provide MediaRecorder or WebRTC.
const mediaCapability = (config, encode) => {
  const {audio, video} = config || {};
  const type = str(config?.type);
  const kinds = encode ? ['record','webrtc'] : ['file','media-source','webrtc'];
  if (!kinds.includes(type) || (audio === undefined && video === undefined))
    throw new TypeError('Invalid media configuration');
  const content = (track, kind) => {
    const text = str(track?.contentType);
    const mime = parseMime(text);
    if (!mime || !(mime.essence.startsWith(kind + '/') || mime.essence.startsWith('application/')) ||
        (type !== 'webrtc' && (mime.params.size > 1 || (mime.params.size && !mime.params.has('codecs')))))
      throw new TypeError('Invalid ' + kind + ' content type');
    return text;
  };
  let supported = false;
  const stream = type === 'media-source' && config.keySystemConfiguration === undefined;
  if (audio !== undefined) {
    const mime = content(audio, 'audio');
    supported = stream && !!streamType(mime);
  }
  if (video !== undefined) {
    const required = key => {
      const value = video?.[key];
      if (value === undefined) throw new TypeError('Missing video ' + key);
      return +value;
    };
    required('bitrate');
    const mime = content(video, 'video');
    const rate = required('framerate');
    const h = toULong(required('height')), w = toULong(required('width'));
    if (!Number.isFinite(rate) || rate <= 0) throw new TypeError('Invalid video framerate');
    supported = (stream ? (audio === undefined || supported) && !!streamType(mime) : type === 'file' && audio === undefined && config.keySystemConfiguration === undefined) &&
      w > 0 && w <= 2048 && h > 0 && h <= 2048 && videoCanPlay(mime) === 'probably';
  }
  const result = {supported, smooth:supported, powerEfficient:false};
  if (!encode) result.keySystemAccess = null;
  return result;
};
class MediaCapabilities {
  constructor() { illegal(); }
  async decodingInfo(c) { navOwn(this, MediaCapabilities); if (c?.keySystemConfiguration !== undefined && !G.isSecureContext) throw new DOMException('Encrypted media needs a secure context.', 'SecurityError'); return mediaCapability(c, false); }
  async encodingInfo(c) { navOwn(this, MediaCapabilities); return mediaCapability(c, true); }
}
tag(MediaCapabilities, 'MediaCapabilities');
const MEDIA_ACTIONS = ['play', 'pause', 'previoustrack', 'nexttrack', 'seekbackward', 'seekforward', 'skipad', 'stop', 'seekto', 'togglemicrophone', 'togglecamera', 'togglescreenshare', 'hangup', 'previousslide', 'nextslide', 'enterpictureinpicture', 'voiceactivity'];
// What a page says about what it plays. Pictures and chapters are kept as
// frozen copies with whole addresses.
const metaList = (v, what, each) => {
  if (v === undefined) return Object.freeze([]);
  if (v === null || typeof v !== 'object' && typeof v !== 'function' || typeof v[Symbol.iterator] !== 'function') throw new TypeError(`${what}: The provided value cannot be converted to a sequence.`);
  return Object.freeze(Array.from(v, each));
};
const metaPictures = (v, what) => metaList(v, what, x => {
  const { sizes = '', src, type = '' } = dictionary(x, what);
  if (src === undefined) throw new TypeError(`${what}: Failed to read the 'src' property from 'MediaImage': Required member is undefined.`);
  let href;
  try { href = new URL(usv(src), document.baseURI).href; } catch { throw new TypeError(`${what}: '${src}' can't be resolved to a valid URL.`); }
  return Object.freeze({ src: href, sizes: str(sizes), type: str(type) });
});
class ChapterInformation {
  constructor() { illegal(); }
  get title() { return navOwn(this, ChapterInformation).title; }
  get startTime() { return navOwn(this, ChapterInformation).startTime; }
  get artwork() { return navOwn(this, ChapterInformation).artwork; }
}
tag(ChapterInformation, 'ChapterInformation');
class MediaMetadata {
  constructor(init = {}) {
    const what = "Failed to construct 'MediaMetadata'";
    const { album = '', artist = '', artwork, chapterInfo, title = '' } = dictionary(init, what);
    NAV.set(this, {
      album: str(album), artist: str(artist), title: str(title), artwork: metaPictures(artwork, what),
      chapterInfo: metaList(chapterInfo, what, x => {
        const { artwork, startTime = 0, title = '' } = dictionary(x, what);
        const c = Object.create(ChapterInformation.prototype);
        NAV.set(c, { artwork: metaPictures(artwork, what), startTime: asDouble(startTime, what), title: str(title) });
        return Object.freeze(c);
      }),
    });
  }
  get title() { return navOwn(this, MediaMetadata).title; }
  set title(v) { navOwn(this, MediaMetadata).title = str(v); }
  get artist() { return navOwn(this, MediaMetadata).artist; }
  set artist(v) { navOwn(this, MediaMetadata).artist = str(v); }
  get album() { return navOwn(this, MediaMetadata).album; }
  set album(v) { navOwn(this, MediaMetadata).album = str(v); }
  get artwork() { return navOwn(this, MediaMetadata).artwork; }
  set artwork(v) {
    const own = navOwn(this, MediaMetadata), what = "Failed to set the 'artwork' property on 'MediaMetadata'";
    if (v === undefined) throw new TypeError(`${what}: The provided value cannot be converted to a sequence.`);
    own.artwork = metaPictures(v, what);
  }
  get chapterInfo() { return navOwn(this, MediaMetadata).chapterInfo; }
}
tag(MediaMetadata, 'MediaMetadata');
class MediaSession {
  constructor() { illegal(); }
  get metadata() { return navOwn(this, MediaSession).metadata || null; }
  set metadata(v) {
    const own = navOwn(this, MediaSession);
    if (v !== null && v !== undefined && !navIs(v, MediaMetadata)) throw new TypeError("Failed to set the 'metadata' property on 'MediaSession': Failed to convert value to 'MediaMetadata'.");
    own.metadata = v;
  }
  get playbackState() { return navOwn(this, MediaSession).state || 'none'; }
  set playbackState(v) { if (['none', 'paused', 'playing'].includes(v)) navOwn(this, MediaSession).state = v; }
  setActionHandler(action, handler) {
    need(2, arguments, "'setActionHandler' on 'MediaSession'");
    navOwn(this, MediaSession);
    action = str(action);
    if (!MEDIA_ACTIONS.includes(action)) throw new TypeError(`Failed to execute 'setActionHandler' on 'MediaSession': The provided value '${action}' is not a valid enum value of type MediaSessionAction.`);
    if (handler !== null && handler !== undefined && typeof handler !== 'function') throw new TypeError("Failed to execute 'setActionHandler' on 'MediaSession': parameter 2 is not of type 'Function'.");
  }
  setPositionState(state) {
    navOwn(this, MediaSession);
    const { duration, position, playbackRate } = dictionary(state, "'setPositionState' on 'MediaSession'");
    const bad = why => { throw new TypeError(`Failed to execute 'setPositionState' on 'MediaSession': ${why}`); };
    const length = duration === undefined ? undefined : Number(duration), at = position === undefined ? 0 : asDouble(position, 'MediaSession'), rate = playbackRate === undefined ? 1 : asDouble(playbackRate, 'MediaSession');
    if (Number.isNaN(length)) bad('The provided double value is non-finite.');
    if (length === undefined) { if (position !== undefined || playbackRate !== undefined) bad('The duration must be provided.'); return; }
    if (length < 0) bad('The provided duration cannot be less than zero.');
    if (at < 0) bad('The provided position cannot be less than zero.');
    if (at > length) bad('The provided position cannot be greater than the duration.');
    if (rate === 0) bad('The provided playbackRate cannot be equal to zero.');
  }
  setMicrophoneActive() {} setCameraActive() {}
}
tag(MediaSession, 'MediaSession');
class CredentialsContainer {
  constructor() { illegal(); }
  get() { navOwn(this, CredentialsContainer); return Promise.resolve(null); }
  store(c) { navOwn(this, CredentialsContainer); return Promise.resolve(c); }
  create() { navOwn(this, CredentialsContainer); return Promise.resolve(null); }
  preventSilentAccess() { navOwn(this, CredentialsContainer); return Promise.resolve(); }
}
tag(CredentialsContainer, 'CredentialsContainer');

const navOnce = new Map();
const navObject = (k, f, C = Navigator) => function () {
  if (!(this instanceof C)) throw new TypeError('Illegal invocation');
  if (!navOnce.has(k)) navOnce.set(k, f());
  return navOnce.get(k);
};
getters(Navigator.prototype, {
  connection: navObject('connection', () => navMade(NetworkInformation, {}, Object.setPrototypeOf(new EventTarget(), NetworkInformation.prototype))),
  userAgentData: navObject('uad', () => navMade(NavigatorUAData)),
  permissions: navObject('permissions', () => navMade(Permissions)),
  clipboard: navObject('clipboard', () => navMade(Clipboard, {}, Object.setPrototypeOf(new EventTarget(), Clipboard.prototype))),
  storage: navObject('storage', () => navMade(StorageManager)),
  locks: navObject('locks', () => navMade(LockManager)),
  mediaDevices: navObject('mediaDevices', () => navMade(MediaDevices, {}, Object.setPrototypeOf(new EventTarget(), MediaDevices.prototype))),
  geolocation: navObject('geolocation', () => navMade(Geolocation)),
  userActivation: navObject('userActivation', () => navMade(UserActivation)),
  wakeLock: navObject('wakeLock', () => navMade(WakeLock)),
  plugins: navObject('plugins', () => navMade(PluginArray)),
  mimeTypes: navObject('mimeTypes', () => navMade(MimeTypeArray)),
  windowControlsOverlay: navObject('windowControlsOverlay', () => navMade(WindowControlsOverlay, {}, Object.setPrototypeOf(new EventTarget(), WindowControlsOverlay.prototype))),
  mediaCapabilities: navObject('mediaCapabilities', () => navMade(MediaCapabilities)),
  mediaSession: navObject('mediaSession', () => navMade(MediaSession)),
  credentials: navObject('credentials', () => navMade(CredentialsContainer)),
  deviceMemory: function () { if (!(this instanceof Navigator)) throw new TypeError('Illegal invocation'); return 8; },
  globalPrivacyControl: function () { if (!(this instanceof Navigator)) throw new TypeError('Illegal invocation'); return !!K.emulated.gpc; },
  pdfViewerEnabled: function () { if (!(this instanceof Navigator)) throw new TypeError('Illegal invocation'); return false; },
  productSub: function () { if (!(this instanceof Navigator)) throw new TypeError('Illegal invocation'); return '20030107'; },
  vendorSub: function () { if (!(this instanceof Navigator)) throw new TypeError('Illegal invocation'); return ''; },
});
Navigator.prototype.getGamepads = function getGamepads() { return [null, null, null, null]; };
Navigator.prototype.getBattery = function getBattery() { return Promise.resolve({ charging: true, chargingTime: 0, dischargingTime: Infinity, level: 1, addEventListener() {}, removeEventListener() {} }); };
Navigator.prototype.registerProtocolHandler = function registerProtocolHandler(scheme, url) {
  if (!(this instanceof Navigator)) throw new TypeError('Illegal invocation');
  need(2, arguments, "'registerProtocolHandler' on 'Navigator'");
  str(scheme);
  usv(url);
};
Navigator.prototype.unregisterProtocolHandler = function unregisterProtocolHandler(scheme, url) {
  if (!(this instanceof Navigator)) throw new TypeError('Illegal invocation');
  need(2, arguments, "'unregisterProtocolHandler' on 'Navigator'");
  str(scheme);
  usv(url);
};
Navigator.prototype.setAppBadge = function setAppBadge() { return Promise.resolve(); };
Navigator.prototype.clearAppBadge = function clearAppBadge() { return Promise.resolve(); };
Navigator.prototype.requestMediaKeySystemAccess = function requestMediaKeySystemAccess() { return Promise.reject(new DOMException('Unsupported keySystem or supportedConfigurations.', 'NotSupportedError')); };
Navigator.prototype.getInstalledRelatedApps = function getInstalledRelatedApps() { return Promise.resolve([]); };
members(Navigator.prototype);

// -- notifications: nobody sees them, so one that is allowed counts as shown
class Notification extends EventTarget {
  constructor(title, options) {
    super();
    if (arguments.length < 1) throw new TypeError("Failed to construct 'Notification': 1 argument required, but only 0 present.");
    const o = options && typeof options === 'object' ? options : {};
    const clonedData = o.data !== undefined ? deserialize(serialize(o.data, [], "construct 'Notification'", true, true)).value : null;
    const own = { title: str(title), body: o.body, tag: o.tag, data: clonedData, open: permissionState('notifications') === 'granted' };
    NAV.set(this, own);
    setTimeout(() => fireSimple(this, own.open ? 'show' : 'error'), 0);
  }
  static get permission() { const state = permissionState('notifications'); return state === 'prompt' ? 'default' : state; }
  static requestPermission(cb) {
    if (permissionState('notifications') === 'prompt') K.refusePermission('notifications');
    const answer = Notification.permission;
    if (typeof cb === 'function') setTimeout(() => cb(answer), 0);
    return Promise.resolve(answer);
  }
  static get maxActions() { return 2; }
  get title() { return navOwn(this, Notification).title; }
  get body() { return str(navOwn(this, Notification).body ?? ''); }
  get tag() { return str(navOwn(this, Notification).tag ?? ''); }
  get data() { return navOwn(this, Notification).data ?? null; }
  close() {
    const own = navOwn(this, Notification);
    if (!own.open) return;
    own.open = false;
    setTimeout(() => fireSimple(this, 'close'), 0);
  }
}
tag(Notification, 'Notification');
onHandlers(Notification.prototype, ['click', 'show', 'error', 'close']);

// -- scheduling tasks by priority
const PRIORITIES = ['user-blocking', 'user-visible', 'background'];
const taskPriority = (v, member, dict, what) => {
  v = str(v);
  if (!PRIORITIES.includes(v)) throw new TypeError(`${what}: Failed to read the '${member}' property from '${dict}': The provided value '${v}' is not a valid enum value of type TaskPriority.`);
  return v;
};
const dictOf = (v, name, what) => { if (v !== undefined && v !== null && typeof v !== 'object' && typeof v !== 'function') throw new TypeError(`${what}: The provided value is not of type '${name}'.`); return v ?? {}; };
const TaskPriorityChangeEvent = subEvent('TaskPriorityChangeEvent', Event, { previousPriority: '' });
expose('TaskPriorityChangeEvent', TaskPriorityChangeEvent);
// What a TaskSignal knows of its priority. One made by TaskSignal.any can
// follow another's: `from` is then the one that is in charge.
const PRIORITY = $.symbol('priority');
const ownPriority = priority => ({ priority, from: null, followers: [], moves: new Set(), changing: false });
const priorityOf = s => (s && s[PRIORITY] ? s[PRIORITY].from || s[PRIORITY] : null);
const asTaskSignal = (s, own) => { Object.setPrototypeOf(s, TaskSignal.prototype); hide(s, PRIORITY, own); return s; };
class TaskSignal extends AbortSignal {
  constructor() { illegal(); }
  get priority() { const p = isAbortSignal(this) && priorityOf(this); if (!p) throw new TypeError('Illegal invocation'); return p.priority; }
  static any(signals, init) {
    need(1, arguments, "'any' on 'TaskSignal'");
    const what = "Failed to execute 'any' on 'TaskSignal'", list = [...signals];
    for (const s of list) if (!isAbortSignal(s)) throw new TypeError(what + ": Failed to convert value to 'AbortSignal'.");
    const wish = dictOf(init, 'TaskSignalAnyInit', what).priority, from = typeof wish === 'object' && priorityOf(wish);
    const own = ownPriority(from ? from.priority : wish === undefined ? 'user-visible' : taskPriority(wish, 'priority', 'TaskSignalAnyInit', what));
    const s = asTaskSignal(anySignal(list), own);
    if (from) { own.from = from; from.followers.push(s); }
    return s;
  }
}
tag(TaskSignal, 'TaskSignal');
Object.defineProperty(TaskSignal, 'any', { enumerable: true });
onHandlers(TaskSignal.prototype, ['prioritychange']);
class TaskController extends AbortController {
  constructor(init) {
    super();
    const what = "Failed to construct 'TaskController'", wish = dictOf(init, 'TaskControllerInit', what).priority;
    asTaskSignal(this.signal, ownPriority(wish === undefined ? 'user-visible' : taskPriority(wish, 'priority', 'TaskControllerInit', what)));
  }
  setPriority(p) {
    need(1, arguments, "'setPriority' on 'TaskController'");
    const signal = this.signal, own = signal[PRIORITY];
    p = str(p);
    if (!PRIORITIES.includes(p)) throw new TypeError(`Failed to execute 'setPriority' on 'TaskController': The provided value '${p}' is not a valid enum value of type TaskPriority.`);
    if (own.changing) throw new DOMException("Failed to execute 'setPriority' on 'TaskController': Cannot change priority when a prioritychange event is in progress.", 'NotAllowedError');
    const was = own.priority;
    if (was === p) return;
    own.changing = true;
    own.priority = p;
    own.moves.forEach(move => move());
    for (const s of [signal, ...own.followers]) fire(s, new TaskPriorityChangeEvent('prioritychange', { previousPriority: was }));
    own.changing = false;
  }
}
tag(TaskController, 'TaskController');
// What waits, by rank: for each priority what goes on after a yield, then
// what is new. A task leaves its place empty when it moves or is aborted.
// The frames of a page wait in the same lines.
// (Read from the page's state each time: the copy of a frame's scripts that
// new frames start from can't hold objects of another window.)
const waitingTasks = () => treeState.tasks ??= Object.assign(PRIORITIES.flatMap(() => [{ list: [], at: 0 }, { list: [], at: 0 }]), { seq: 0 });
const BACKGROUND_RANK = 4;
let soonArmed = false, lateArmed = false;
const nextWaiting = rank => {
  const q = waitingTasks()[rank];
  while (q.at < q.list.length && !q.list[q.at].task?.waits()) q.at++;
  if (q.at === q.list.length) { q.list = []; q.at = 0; return null; }
  if (q.at > 256 && q.at * 2 > q.list.length) { q.list = q.list.slice(q.at); q.at = 0; }
  return q.list[q.at];
};
// Background tasks wait like a timer, behind what the page has to do.
const armTasks = () => {
  for (let rank = 0; rank < waitingTasks().length; rank++) {
    if (!nextWaiting(rank)) continue;
    if (rank < BACKGROUND_RANK) { if (!soonArmed) { soonArmed = true; queueTask(() => { soonArmed = false; runWaiting(); }); } }
    else if (!lateArmed) { lateArmed = true; setTimeout(() => { lateArmed = false; runWaiting(); }, 0); }
    return;
  }
};
const runWaiting = () => {
  for (let rank = 0; rank < waitingTasks().length; rank++) {
    const place = nextWaiting(rank);
    if (!place) continue;
    const task = place.task;
    waitingTasks()[rank].at++;
    place.task = null;
    armTasks();
    task.run();
    return;
  }
};
// The state that a task runs in, which what it awaits keeps: whose scheduler
// it is, its fixed priority or the signal's, and the signal that aborts it.
const rankOf = task => PRIORITIES.indexOf(task.state.from ? task.state.from.priority : task.state.priority) * 2 + (task.goesOn ? 0 : 1);
const placeTask = task => {
  const { list, at } = waitingTasks()[rankOf(task)], place = { task, seq: task.seq };
  let i = list.length;
  while (i > at && list[i - 1].seq > task.seq) i--;
  if (i === list.length) list.push(place); else list.splice(i, 0, place);
  task.place = place;
};
const startTask = (state, goesOn, delay, work, resolve, reject) => {
  // (A window that is gone runs nothing more.)
  const { signal, from } = state, task = { state, goesOn, seq: 0, place: null, run: null, waits: () => $.taskState() !== false };
  const move = () => { task.place.task = null; placeTask(task); armTasks(); };
  const leave = () => { from?.moves.delete(move); if (task.place) task.place.task = null; };
  const aborted = () => { task.run = null; leave(); reject(signal[AB].reason); };
  task.run = () => {
    leave();
    work();
    signal?.[ALGOS].delete(aborted);
  };
  signal?.[ALGOS].add(aborted);
  const queue = () => {
    if (!task.run) return;
    task.seq = ++waitingTasks().seq;
    from?.moves.add(move);
    placeTask(task);
    armTasks();
  };
  if (delay > 0) setTimeout(queue, delay); else queue();
};
const inTaskState = (state, run) => {
  const was = $.taskState();
  $.taskState(state);
  try { return run(); } finally { $.taskState(was); }
};
const DETACHED_TASKS = 'The window is detached.';
class Scheduler {
  constructor() { illegal(); }
  postTask(callback, options) {
    try {
      const what = "Failed to execute 'postTask' on 'Scheduler'";
      navOwn(this, Scheduler);
      need(1, arguments, "'postTask' on 'Scheduler'");
      if (typeof callback !== 'function') throw new TypeError(what + ": parameter 1 is not of type 'Function'.");
      const wish = dictOf(options, 'SchedulerPostTaskOptions', what);
      let { delay } = wish;
      delay = delay === undefined ? 0 : Math.trunc(Number(delay));
      if (!(delay >= 0 && delay <= Number.MAX_SAFE_INTEGER)) throw new TypeError(what + ": Failed to read the 'delay' property from 'SchedulerPostTaskOptions': Value is outside the 'unsigned long long' value range.");
      let { priority } = wish;
      if (priority !== undefined) priority = taskPriority(priority, 'priority', 'SchedulerPostTaskOptions', what);
      const { signal } = wish;
      if (signal !== undefined && !isAbortSignal(signal)) throw new TypeError(what + ": Failed to read the 'signal' property from 'SchedulerPostTaskOptions': Failed to convert value to 'AbortSignal'.");
      if ($.taskState() === false) throw new DOMException(DETACHED_TASKS, 'NotSupportedError');
      if (signal?.[AB].aborted) return Promise.reject(signal[AB].reason);
      const state = { owner: this, signal, priority: priority || 'user-visible', from: priority ? null : priorityOf(signal) };
      return new Promise((resolve, reject) => startTask(state, false, delay, () => inTaskState(state, () => {
        try { resolve(K.scriptTimed('user-callback', 'SchedulerPostTaskCallback', callback, () => callback())); } catch (e) { reject(e); }
      }), resolve, reject));
    } catch (e) { return Promise.reject(e); }
  }
  yield() {
    try {
      navOwn(this, Scheduler);
      const now = $.taskState();
      if (now === false) throw new DOMException(DETACHED_TASKS, 'NotSupportedError');
      const state = now && now.owner === this ? now : { owner: this, signal: undefined, priority: 'user-visible', from: null };
      if (state.signal?.[AB].aborted) return Promise.reject(state.signal[AB].reason);
      return new Promise((resolve, reject) => startTask(state, true, 0, resolve, resolve, reject));
    } catch (e) { return Promise.reject(e); }
  }
}
tag(Scheduler, 'Scheduler');
const windowScheduler = navMade(Scheduler);
expose('scheduler', windowScheduler);

// -- idle callbacks
const IDLE = $.symbol('idle deadline');
const idleOf = d => { const s = d === null || typeof d !== 'object' ? null : d[IDLE]; if (!s) throw new TypeError('Illegal invocation'); return s; };
// The time until something else has to run: a frame, or the next timer.
const idleRoom = () => Math.min(K.rafOn ? 16 : 50, $.idleFor());
class IdleDeadline {
  constructor() { illegal(); }
  timeRemaining() { const s = idleOf(this); return s.timedOut ? 0 : Math.max(0, Math.min(s.end - performance.now(), idleRoom())); }
  get didTimeout() { return idleOf(this).timedOut; }
}
tag(IdleDeadline, 'IdleDeadline');
// While the page draws frames, what an idle callback asks for waits for the
// time after the next one, as in Chromium. (Without frames Chromium waits
// 50 ms, which would only make pages that work in idle time slower.)
let idleNext = 1, idleArmed = false, idleBusy = false, idleOver = 0;
const idleWaiting = new Map(), IDLE_STATE = { owner: windowScheduler, signal: undefined, priority: 'background', from: null };
// Someone who types isn't idle between two keys: after any input, what an idle
// callback asks for waits until a frame's time has gone by without more.
const inputRest = () => Math.max(0, 16 - $.inputAgo());
// (Not while an idle callback runs: this timer would end its time.)
const armIdle = () => {
  if (idleArmed || idleBusy || !idleWaiting.size) return;
  idleArmed = true;
  let first = Infinity;
  for (const wait of idleWaiting.values()) first = Math.min(first, wait.after);
  setTimeout(runIdle, Math.max(1, Math.ceil(Math.max(first - performance.now(), inputRest()))));
};
const runIdle = () => {
  idleArmed = false;
  if (inputRest() === 0) for (const [id, wait] of idleWaiting) {
    if (wait.after > performance.now()) continue;
    if (performance.now() >= wait.until) idleCall(id, true);
    else if (idleRoom() > 0) idleCall(id, false);
    break;
  }
  armIdle();
};
const idleCall = (id, timedOut) => {
  const wait = idleWaiting.get(id);
  if (!wait) return;
  idleWaiting.delete(id);
  clearTimeout(wait.timer);
  const deadline = Object.create(IdleDeadline.prototype);
  const now = performance.now();
  hide(deadline, IDLE, { end: now + 50, timedOut });
  idleOver = K.rafOn ? now + idleRoom() : 0;
  idleBusy = true;
  try { inTaskState(IDLE_STATE, () => K.scriptTimed('user-callback', 'IdleRequestCallback', wait.callback, () => wait.callback(deadline))); } finally { idleBusy = false; idleOver = 0; armIdle(); }
};
exposeMethods({
  requestIdleCallback(callback, options = undefined) {
    checkWindow(this);
    need(1, arguments, "'requestIdleCallback' on 'Window'");
    const what = "Failed to execute 'requestIdleCallback' on 'Window'";
    if (typeof callback !== 'function') throw new TypeError(what + ': The callback provided as parameter 1 is not a function.');
    const timeout = toULong(dictOf(options, 'IdleRequestOptions', what).timeout ?? 0), id = idleNext++;
    idleWaiting.set(id, { callback, after: idleOver, until: timeout ? performance.now() + timeout : Infinity, timer: timeout ? setTimeout(() => idleCall(id, true), timeout) : 0 });
    armIdle();
    return id;
  },
  cancelIdleCallback(id) {
    checkWindow(this);
    need(1, arguments, "'cancelIdleCallback' on 'Window'");
    const wait = idleWaiting.get(toULong(id));
    if (wait) { clearTimeout(wait.timer); idleWaiting.delete(toULong(id)); }
  },
});
for (const k of ['requestIdleCallback', 'cancelIdleCallback']) Object.defineProperty(G, k, { enumerable: true });

// -- the window's bars, and what is outside it
class BarProp { constructor() { illegal(); } get visible() { navOwn(this, BarProp); return true; } }
tag(BarProp, 'BarProp');
for (const k of ['locationbar', 'menubar', 'personalbar', 'scrollbars', 'statusbar', 'toolbar']) { const b = navMade(BarProp); getter(k, () => b); }
class External { constructor() { illegal(); } AddSearchProvider() { navOwn(this, External); } IsSearchProviderInstalled() { navOwn(this, External); } }
tag(External, 'External');
const external_ = navMade(External);
getter('external', () => external_);
roGetter('originAgentCluster', () => K.originAgentCluster);
getter('credentialless', () => false);
expose('offscreenBuffering', true);
exposeEnum('moveBy', function moveBy(x, y) { checkGlobal(this); need(2, arguments, "'moveBy' on 'Window'"); });
exposeEnum('moveTo', function moveTo(x, y) { checkGlobal(this); need(2, arguments, "'moveTo' on 'Window'"); });
// Only a window that a script opened with a size changes it, as the host knows.
const resizeWindow = (width, height) => { if (!K.inFrame) $.post('resizeWindow', JSON.stringify({ width, height })); };
exposeEnum('resizeBy', function resizeBy(x, y) { checkGlobal(this); need(2, arguments, "'resizeBy' on 'Window'"); const v = vp(); resizeWindow(v[0] + toLong(x), v[1] + toLong(y)); });
exposeEnum('resizeTo', function resizeTo(x, y) { checkGlobal(this); need(2, arguments, "'resizeTo' on 'Window'"); resizeWindow(toLong(x), toLong(y)); });
exposeEnum('captureEvents', function captureEvents() { checkGlobal(this); }); exposeEnum('releaseEvents', function releaseEvents() { checkGlobal(this); });

// -- the screen
const orientationNow = () => {
  if (K.emulated.orientation) return K.emulated.orientation;
  const [w, h] = vp();
  return { type: w >= h ? 'landscape-primary' : 'portrait-primary', angle: 0 };
};
class ScreenOrientation extends EventTarget {
  constructor() { illegal(); }
  get type() { navOwn(this, ScreenOrientation); return orientationNow().type; }
  get angle() { navOwn(this, ScreenOrientation); return orientationNow().angle; }
  lock() { navOwn(this, ScreenOrientation); return Promise.reject(new DOMException('screen.orientation.lock() is not available on this device.', 'NotSupportedError')); }
  unlock() { navOwn(this, ScreenOrientation); }
}
tag(ScreenOrientation, 'ScreenOrientation');
onHandlers(ScreenOrientation.prototype, ['change']);
// A window without a page has no screen.
const screenArea = () => (K.left ? [0, 0] : K.screenSize());
class Screen {
  constructor() { illegal(); }
  get width() { navOwn(this, Screen); return screenArea()[0]; }
  get height() { navOwn(this, Screen); return screenArea()[1]; }
  get availWidth() { navOwn(this, Screen); return screenArea()[0]; }
  get availHeight() { navOwn(this, Screen); return screenArea()[1]; }
  get availLeft() { navOwn(this, Screen); return 0; }
  get availTop() { navOwn(this, Screen); return 0; }
  get colorDepth() { navOwn(this, Screen); return 24; }
  get pixelDepth() { navOwn(this, Screen); return 24; }
  get isExtended() { navOwn(this, Screen); return false; }
  get orientation() { return navOwn(this, Screen).orientation; }
}
tag(Screen, 'Screen');
const screen_ = navMade(Screen, { orientation: navMade(ScreenOrientation, {}, Object.setPrototypeOf(new EventTarget(), ScreenOrientation.prototype)) }, Object.create(Screen.prototype));
// A page that nobody sees hears that the screen turned once it is seen.
let turnedTo;
K.screenTurned = () => {
  const to = JSON.stringify(K.emulated.orientation ?? null), starts = turnedTo === undefined;
  if (to === turnedTo || !starts && K.hidden) return;
  turnedTo = to;
  if (!starts) fireSimple(navOwn(screen_, Screen).orientation, 'change');
};
K.emulationWatchers.push(K.screenTurned);
delete G.screen;
getter('screen', () => screen_);
class VisualViewport extends EventTarget {
  constructor() { illegal(); }
  get offsetLeft() { if (this !== visualViewportObj) illegal(); return visual.x; }
  get offsetTop() { if (this !== visualViewportObj) illegal(); return visual.y; }
  get pageLeft() { if (this !== visualViewportObj) illegal(); return vp()[2] + visual.x; }
  get pageTop() { if (this !== visualViewportObj) illegal(); return vp()[3] + visual.y; }
  get width() { if (this !== visualViewportObj) illegal(); return $.viewport(true, 0)[0] / visual.scale; }
  get height() { if (this !== visualViewportObj) illegal(); return $.viewport(true, 0)[1] / visual.scale; }
  get scale() { if (this !== visualViewportObj) illegal(); return visual.scale; }
}
tag(VisualViewport, 'VisualViewport');
onHandlers(VisualViewport.prototype, ['resize', 'scroll', 'scrollend']);
Object.setPrototypeOf(visualViewportObj, VisualViewport.prototype);
{
  // The rectangles of an element or pseudo-element, of the box asked for.
  const BOXES = ['margin', 'border', 'padding', 'content'];
  const geomRects = (node, box = 'border') => {
    if (node instanceof Element && box === 'border') return [...node.getClientRects()];
    const [n, part] = pseudoPlace(node), all = n && $.boxEdges(n, part);
    if (!all) return [];
    const side = i => box === 'margin' ? -all[1 + i] : box === 'border' ? 0 : all[5 + i] + (box === 'content' ? all[9 + i] : 0);
    const [top, right, bottom, left] = [0, 1, 2, 3].map(side), out = [], last = all.length - 4;
    for (let i = 13; i <= last; i += 4) {
      // What a line has only a part of has its sides at its ends.
      const l = all[0] && i > 13 ? 0 : left, r = all[0] && i < last ? 0 : right;
      out.push(new DOMRect(all[i] + l, all[i + 1] + top, Math.max(0, all[i + 2] - l - r), Math.max(0, all[i + 3] - top - bottom)));
    }
    return out;
  };
  const geomBox = (node, box = 'border') => {
    if (box !== 'border' && (node instanceof Element || node instanceof CSSPseudoElement)) return geomRects(node, box)[0] || new DOMRect();
    if (node instanceof Document) return new DOMRect(0, 0, vp()[0], vp()[1]);
    if (node instanceof Element) return node.getBoundingClientRect();
    if (node instanceof Text) { const r = document.createRange(); r.selectNodeContents(node); return r.getBoundingClientRect(); }
    return geomRects(node)[0] || new DOMRect();
  };
  const geomShift = (to, from, options) => {
    const a = geomBox(from, options?.fromBox), b = geomBox(to, options?.toBox);
    return [a.x - b.x, a.y - b.y];
  };
  const checkGeom = o => { if (!(o instanceof Text) && !(o instanceof Element) && !(o instanceof CSSPseudoElement) && !(o instanceof Document)) illegal(); };
  const geomMethods = {
    getBoxQuads(options = {}) {
      checkGeom(this);
      const box = options?.box === undefined ? 'border' : str(options.box), to = options?.relativeTo ?? null;
      if (!BOXES.includes(box)) throw new TypeError(`Failed to execute 'getBoxQuads': The provided value '${box}' is not a valid enum value of type CSSBoxType.`);
      if (to !== null) checkGeom(to);
      const from = to === null || to instanceof Document ? new DOMRect() : geomBox(to);
      let list = this instanceof Element || this instanceof CSSPseudoElement ? geomRects(this, box) : [geomBox(this)];
      if (!list.length && this instanceof Element) list = [this.getBoundingClientRect()];
      return list.map(r => DOMQuad.fromRect(new DOMRect(r.x - from.x, r.y - from.y, r.width, r.height)));
    },
    convertQuadFromNode(quad, from, options = {}) {
      checkGeom(this); need(2, arguments, "'convertQuadFromNode'"); checkGeom(from);
      const q = DOMQuad.fromQuad(quad), [dx, dy] = geomShift(this, from, options);
      return new DOMQuad(...['p1', 'p2', 'p3', 'p4'].map(k => ({ x: q[k].x + dx, y: q[k].y + dy, z: q[k].z, w: q[k].w })));
    },
    convertRectFromNode(rect, from, options = {}) {
      checkGeom(this); need(2, arguments, "'convertRectFromNode'"); checkGeom(from);
      return this.convertQuadFromNode(DOMQuad.fromRect(rect), from, options);
    },
    convertPointFromNode(point, from, options = {}) {
      checkGeom(this); need(2, arguments, "'convertPointFromNode'"); checkGeom(from);
      const p = DOMPoint.fromPoint(point), [dx, dy] = geomShift(this, from, options);
      return new DOMPoint(p.x + dx, p.y + dy, p.z, p.w);
    },
  };
  for (const C of [Text, Element, CSSPseudoElement, Document])
    for (const [k, fn] of Object.entries(geomMethods))
      _defProp(C.prototype, k, { value: fn, writable: true, configurable: true, enumerable: true });
}

// The host owns the named caches. Standalone documents have the same
// operations with a store local to the lifetime of the script engine.
let localCaches;
const cacheAsk = async data => {
  if (!K.may('same-origin')) fail('SecurityError', 'Cache storage is disabled in this context');
  const result = K.hostCache ? await K.hostAsk('cacheStorage',data) :
    (localCaches ??= new CacheStore()).ask(K,'local','local',data);
  if (result.error) fail(result.error, 'Cache storage operation failed');
  return result.value;
};
const cacheOptions = o => ({
  ignoreMethod:!!o?.ignoreMethod, ignoreVary:!!o?.ignoreVary, ignoreSearch:!!o?.ignoreSearch,
});
const cacheHeaders = h => h[HL].list.map(pair => pair.slice());
const cacheRequest = input => input instanceof Request ? input : new Request(input);
const cacheQuery = input => {
  const r = cacheRequest(input)[BODY];
  return {url:r.url,method:r.method,headers:cacheHeaders(r.headers)};
};
const cacheRestoreRequest = r => {
  const req = Object.create(Request.prototype);
  hide(req, BODY, {...r, headers:newHeaders('immutable',r.headers), body:null, signal:anySignal([])});
  return req;
};
const cacheRestoreResponse = r => {
  if (!r) return undefined;
  const body = r.body === null ? null : {bytes:atob(r.body), stream:null, used:false};
  return newResponse({...r, body}, 'immutable');
};
const cacheCheck = req => {
  if (req.method !== 'GET' || !/^https?:/.test(req.url)) throw new TypeError('Expected an HTTP(S) GET request');
};
const cacheEntry = async (req, res) => {
  cacheCheck(req);
  if (!(res instanceof Response)) throw new TypeError('Expected a Response');
  const r = req[BODY], s = res[BODY];
  if (s.status === 206) throw new TypeError('Cannot store a partial response');
  const vary = (headerGet(s.headers[HL], 'vary') || '').split(',').map(k => lc(k.trim())).filter(Boolean);
  if (vary.includes('*')) throw new TypeError('Cannot store a response with Vary: *');
  // Copy the metadata before reading a possibly asynchronous body. Never
  // serialize a caller's signal, streams or references to a live Headers.
  const request = {url:r.url, method:r.method, headers:cacheHeaders(r.headers), mode:r.mode,
    credentials:r.credentials, cache:r.cache, redirect:r.redirect, referrer:r.referrer,
    referrerPolicy:r.referrerPolicy, integrity:r.integrity, keepalive:r.keepalive,
    destination:r.destination, navigation:r.navigation};
  const response = {url:s.url, redirected:s.redirected, status:s.status, statusText:s.statusText,
    type:s.type, headers:cacheHeaders(s.headers), body:null};
  if (s.body) response.body = await consume(s.body, bytes => btoa(bytes));
  return {request, response, vary};
};
class Cache {
  constructor() { illegal(); }
  async match(req, options) {
    const {cacheId} = navOwn(this, Cache);
    need(1, arguments, "'match' on 'Cache'");
    return cacheRestoreResponse(await cacheAsk({op:'match', cacheId, query:cacheQuery(req), options:cacheOptions(options)}));
  }
  async matchAll(req = undefined, options) {
    const {cacheId} = navOwn(this, Cache);
    const query = req === undefined ? undefined : cacheQuery(req);
    return (await cacheAsk({op:'all', cacheId, query, options:cacheOptions(options)})).map(cacheRestoreResponse);
  }
  async add(req) {
    need(1, arguments, "'add' on 'Cache'");
    await this.addAll([req]);
  }
  async addAll(reqs) {
    const {cacheId} = navOwn(this, Cache);
    need(1, arguments, "'addAll' on 'Cache'");
    const list = [...reqs].map(cacheRequest);
    list.forEach(cacheCheck);
    const entries = await Promise.all(list.map(async req => {
      const res = await fetch(req);
      if (!res.ok) throw new TypeError('Request failed');
      return cacheEntry(req,res);
    }));
    await cacheAsk({op:'put',cacheId,entries});
  }
  async put(req, res) {
    const {cacheId} = navOwn(this, Cache);
    need(2, arguments, "'put' on 'Cache'");
    const entry = await cacheEntry(cacheRequest(req),res);
    await cacheAsk({op:'put',cacheId,entries:[entry]});
  }
  async delete(req, options) {
    const {cacheId} = navOwn(this, Cache);
    need(1, arguments, "'delete' on 'Cache'");
    return cacheAsk({op:'delete',cacheId,query:cacheQuery(req),options:cacheOptions(options)});
  }
  async keys(req = undefined, options) {
    const {cacheId} = navOwn(this, Cache);
    const query = req === undefined ? undefined : cacheQuery(req);
    return (await cacheAsk({op:'keys', cacheId, query, options:cacheOptions(options)})).map(cacheRestoreRequest);
  }
}
tag(Cache, 'Cache');
class CacheStorage {
  constructor() { illegal(); }
  async open(name) {
    navOwn(this, CacheStorage);
    need(1, arguments, "'open' on 'CacheStorage'");
    const cacheId = await cacheAsk({op:'open',name:str(name)});
    return navMade(Cache,{cacheId});
  }
  async has(name) {
    navOwn(this, CacheStorage);
    need(1, arguments, "'has' on 'CacheStorage'");
    return cacheAsk({op:'has',name:str(name)});
  }
  async delete(name) {
    navOwn(this, CacheStorage);
    need(1, arguments, "'delete' on 'CacheStorage'");
    return cacheAsk({op:'unlink',name:str(name)});
  }
  async keys() { navOwn(this, CacheStorage); return cacheAsk({op:'names'}); }
  async match(req, options) {
    navOwn(this, CacheStorage);
    need(1, arguments, "'match' on 'CacheStorage'");
    const name = options?.cacheName === undefined ? undefined : str(options.cacheName);
    return cacheRestoreResponse(await cacheAsk({op:'find',name,query:cacheQuery(req),options:cacheOptions(options)}));
  }
}
tag(CacheStorage, 'CacheStorage');
const caches_ = navMade(CacheStorage);
getter('caches', () => { if (!G.isSecureContext) throw new DOMException('Cache storage is disabled because the context is not secure.', 'SecurityError'); return caches_; });

// -- cookies, read and written asynchronously
const cookieList = () => (G.document && document.cookie ? document.cookie.split('; ').map(c => { const i = c.indexOf('='); return i < 0 ? { name: '', value: c } : { name: c.slice(0, i), value: c.slice(i + 1) }; }) : []);
class CookieChangeEvent extends Event {
  constructor(type, eventInitDict = {}) {
    need(1, arguments, "'CookieChangeEvent'");
    super(type, eventInitDict);
    const d = eventInitDict && typeof eventInitDict === 'object' ? eventInitDict : {};
    NAV.set(this, {
      changed: Object.freeze(d.changed ? [...d.changed] : []),
      deleted: Object.freeze(d.deleted ? [...d.deleted] : []),
    });
  }
  get changed() { return navOwn(this, CookieChangeEvent).changed; }
  get deleted() { return navOwn(this, CookieChangeEvent).deleted; }
}
tag(CookieChangeEvent, 'CookieChangeEvent');
class CookieStoreManager {
  constructor() { illegal(); }
  subscribe(subscriptions) {
    if (!navIs(this, CookieStoreManager)) return Promise.reject(new TypeError('Illegal invocation'));
    if (arguments.length < 1) return Promise.reject(new TypeError("Failed to execute 'subscribe' on 'CookieStoreManager': 1 argument required, but only 0 present."));
    const s = NAV.get(this);
    try { for (const sub of subscriptions) s.subs.push({ name: sub.name, url: sub.url }); } catch (e) { return Promise.reject(e); }
    return Promise.resolve();
  }
  getSubscriptions() {
    if (!navIs(this, CookieStoreManager)) return Promise.reject(new TypeError('Illegal invocation'));
    return Promise.resolve([...NAV.get(this).subs]);
  }
  unsubscribe(subscriptions) {
    if (!navIs(this, CookieStoreManager)) return Promise.reject(new TypeError('Illegal invocation'));
    if (arguments.length < 1) return Promise.reject(new TypeError("Failed to execute 'unsubscribe' on 'CookieStoreManager': 1 argument required, but only 0 present."));
    const s = NAV.get(this);
    try {
      const rem = [...subscriptions];
      s.subs = s.subs.filter(x => !rem.some(r => r.name === x.name && r.url === x.url));
    } catch (e) { return Promise.reject(e); }
    return Promise.resolve();
  }
}
tag(CookieStoreManager, 'CookieStoreManager');
K.makeCookieStoreManager = () => navMade(CookieStoreManager, { subs: [] });
class CookieStore extends EventTarget {
  constructor() { illegal(); }
  get(name = undefined) {
    if (!navIs(this, CookieStore)) return Promise.reject(new TypeError('Illegal invocation'));
    try {
      const n = name && typeof name === 'object' ? name.name : name;
      return Promise.resolve(cookieList().find(c => n === undefined || c.name === str(n)) || null);
    } catch (e) { return Promise.reject(e); }
  }
  getAll(name = undefined) {
    if (!navIs(this, CookieStore)) return Promise.reject(new TypeError('Illegal invocation'));
    try {
      const n = name && typeof name === 'object' ? name.name : name;
      return Promise.resolve(cookieList().filter(c => n === undefined || c.name === str(n)));
    } catch (e) { return Promise.reject(e); }
  }
  set(name, value = undefined) {
    if (!navIs(this, CookieStore)) return Promise.reject(new TypeError('Illegal invocation'));
    if (arguments.length < 1) return Promise.reject(new TypeError("Failed to execute 'set' on 'CookieStore': 1 argument required, but only 0 present."));
    try {
      const o = name && typeof name === 'object' ? name : { name, value };
      let s = `${str(o.name)}=${str(o.value)}`;
      if (o.expires != null) s += `; expires=${new Date(o.expires).toUTCString()}`;
      if (o.domain) s += `; domain=${o.domain}`;
      s += `; path=${o.path || '/'}`;
      if (o.sameSite) s += `; samesite=${o.sameSite}`;
      if (o.partitioned) s += '; partitioned';
      if (G.document) document.cookie = s;
      return Promise.resolve();
    } catch (e) { return Promise.reject(e); }
  }
  delete(name) {
    if (!navIs(this, CookieStore)) return Promise.reject(new TypeError('Illegal invocation'));
    if (arguments.length < 1) return Promise.reject(new TypeError("Failed to execute 'delete' on 'CookieStore': 1 argument required, but only 0 present."));
    try {
      const o = name && typeof name === 'object' ? name : { name };
      if (G.document) document.cookie = `${str(o.name)}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=${o.path || '/'}${o.domain ? '; domain=' + o.domain : ''}`;
      return Promise.resolve();
    } catch (e) { return Promise.reject(e); }
  }
}
tag(CookieStore, 'CookieStore');
onHandlers(CookieStore.prototype, ['change']);
const cookieStore_ = navMade(CookieStore, {}, Object.setPrototypeOf(new EventTarget(), CookieStore.prototype));
Object.defineProperty(G, 'cookieStore', Object.getOwnPropertyDescriptor({ get cookieStore() { checkGlobal(this); return cookieStore_; } }, 'cookieStore'));

// -- speech: no voices to speak with
class SpeechSynthesis extends EventTarget {
  constructor() { illegal(); }
  get pending() { return false; } get speaking() { return false; } get paused() { return false; }
  getVoices() { return []; }
  speak(u) {
    if (!(u instanceof SpeechSynthesisUtterance)) throw new TypeError("Failed to execute 'speak' on 'SpeechSynthesis': parameter 1 is not of type 'SpeechSynthesisUtterance'.");
    const error = activationState().ever ? 'voice-unavailable' : 'not-allowed';
    setTimeout(() => fire(u, new G.SpeechSynthesisErrorEvent('error', { utterance: u, error })), 0);
  }
  cancel() {} pause() {} resume() {}
}
tag(SpeechSynthesis, 'SpeechSynthesis');
onHandlers(SpeechSynthesis.prototype, ['voiceschanged']);
class SpeechSynthesisUtterance extends EventTarget {
  constructor(text) { super(); this.text = text === undefined ? '' : str(text); this.lang = ''; this.voice = null; this.volume = 1; this.rate = 1; this.pitch = 1; }
}
tag(SpeechSynthesisUtterance, 'SpeechSynthesisUtterance');
onHandlers(SpeechSynthesisUtterance.prototype, ['start', 'end', 'error', 'pause', 'resume', 'mark', 'boundary']);
const SPEECH_ERRORS = ['canceled', 'interrupted', 'audio-busy', 'audio-hardware', 'network', 'synthesis-unavailable', 'synthesis-failed', 'language-unavailable', 'voice-unavailable', 'text-too-long', 'invalid-argument', 'not-allowed'];
class SpeechSynthesisEvent extends Event {
  constructor(type, init) {
    const name = new.target === SpeechSynthesisErrorEvent ? 'SpeechSynthesisErrorEvent' : 'SpeechSynthesisEvent';
    need(2, arguments, `'${name}'`);
    super(type, init);
    const d = dictionary(init, `'${name}'`), bad = why => { throw new TypeError(`Failed to construct '${name}': ${why}`); };
    if (d.utterance === undefined) bad("Failed to read the 'utterance' property from 'SpeechSynthesisEventInit': Required member is undefined.");
    if (!(d.utterance instanceof SpeechSynthesisUtterance)) bad("Failed to read the 'utterance' property from 'SpeechSynthesisEventInit': Failed to convert value to 'SpeechSynthesisUtterance'.");
    NAV.set(this, { utterance: d.utterance, charIndex: toULong(d.charIndex ?? 0), charLength: toULong(d.charLength ?? 0), elapsedTime: Math.fround(asDouble(d.elapsedTime ?? 0, name)), name: d.name === undefined ? '' : str(d.name) });
  }
}
for (const k of ['utterance', 'charIndex', 'charLength', 'elapsedTime', 'name']) Object.defineProperty(SpeechSynthesisEvent.prototype, k, { get() { return navOwn(this, SpeechSynthesisEvent)[k]; }, enumerable: true, configurable: true });
tag(SpeechSynthesisEvent, 'SpeechSynthesisEvent');
class SpeechSynthesisErrorEvent extends SpeechSynthesisEvent {
  constructor(type, init) {
    need(2, arguments, "'SpeechSynthesisErrorEvent'");
    super(type, init);
    const error = init.error === undefined ? '' : str(init.error);
    if (!SPEECH_ERRORS.includes(error)) throw new TypeError(`Failed to construct 'SpeechSynthesisErrorEvent': Failed to read the 'error' property from 'SpeechSynthesisErrorEventInit': The provided value '${error}' is not a valid enum value of type SpeechSynthesisErrorCode.`);
    navOwn(this, SpeechSynthesisErrorEvent).error = error;
  }
  get error() { return navOwn(this, SpeechSynthesisErrorEvent).error; }
}
tag(SpeechSynthesisErrorEvent, 'SpeechSynthesisErrorEvent');
const speech_ = Object.setPrototypeOf(new EventTarget(), SpeechSynthesis.prototype);
getter('speechSynthesis', () => speech_);

// -- old names
expose('webkitURL', G.URL);
expose('WebKitMutationObserver', G.MutationObserver);
expose('webkitRequestAnimationFrame', G.requestAnimationFrame);
expose('webkitCancelAnimationFrame', G.cancelAnimationFrame);

// What only a secure context has.
const navInsecure = () => {
  for (const k of ['clipboard', 'credentials', 'storage', 'locks', 'mediaDevices', 'userAgentData', 'wakeLock', 'getInstalledRelatedApps', 'registerProtocolHandler', 'unregisterProtocolHandler', 'setAppBadge', 'clearAppBadge', 'requestMediaKeySystemAccess']) delete Navigator.prototype[k];
  for (const k of ['caches', 'cookieStore', 'CacheStorage', 'Cache', 'Clipboard', 'ClipboardItem', 'GeolocationPosition', 'GeolocationCoordinates', 'LockManager', 'Lock', 'StorageManager', 'NavigatorUAData', 'CookieStore', 'CookieStoreManager', 'CookieChangeEvent', 'MediaDevices', 'WakeLock', 'CredentialsContainer', 'FileSystemHandle', 'FileSystemFileHandle', 'FileSystemDirectoryHandle', 'FileSystemWritableFileStream']) delete G[k];
};

// WorkerNavigator omits Window-only navigator members such as vendor, productSub and geolocation.
K.setupWorkerNavigator = secure => {
  class WorkerNavigator {
    constructor() { illegal(); }
    get userAgent() { if (!(this instanceof WorkerNavigator)) throw new TypeError('Illegal invocation'); return K.userAgent || 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/140.0.0.0 Safari/537.36'; }
    get appVersion() { if (!(this instanceof WorkerNavigator)) throw new TypeError('Illegal invocation'); return this.userAgent.slice(8); }
    get platform() { if (!(this instanceof WorkerNavigator)) throw new TypeError('Illegal invocation'); return 'Linux x86_64'; }
    get product() { if (!(this instanceof WorkerNavigator)) throw new TypeError('Illegal invocation'); return 'Gecko'; }
    get appName() { if (!(this instanceof WorkerNavigator)) throw new TypeError('Illegal invocation'); return 'Netscape'; }
    get appCodeName() { if (!(this instanceof WorkerNavigator)) throw new TypeError('Illegal invocation'); return 'Mozilla'; }
    get language() { if (!(this instanceof WorkerNavigator)) throw new TypeError('Illegal invocation'); return navigatorLanguages()[0]; }
    get languages() { if (!(this instanceof WorkerNavigator)) throw new TypeError('Illegal invocation'); return navigatorLanguages(); }
    get onLine() { if (!(this instanceof WorkerNavigator)) throw new TypeError('Illegal invocation'); return !K.offline; }
    get hardwareConcurrency() { if (!(this instanceof WorkerNavigator)) throw new TypeError('Illegal invocation'); return 4; }
    get deviceMemory() { if (!(this instanceof WorkerNavigator)) throw new TypeError('Illegal invocation'); return 8; }
    get globalPrivacyControl() { if (!(this instanceof WorkerNavigator)) throw new TypeError('Illegal invocation'); return !!K.emulated.gpc; }
  }
  const extra = {
    connection: navObject('connection', () => navMade(NetworkInformation, {}, Object.setPrototypeOf(new EventTarget(), NetworkInformation.prototype)), WorkerNavigator),
    permissions: navObject('permissions', () => navMade(Permissions), WorkerNavigator),
    mediaCapabilities: navObject('mediaCapabilities', () => navMade(MediaCapabilities), WorkerNavigator),
  };
  if (secure) {
    extra.userAgentData = navObject('uad', () => navMade(NavigatorUAData), WorkerNavigator);
    extra.storage = navObject('storage', () => navMade(StorageManager), WorkerNavigator);
    extra.locks = navObject('locks', () => navMade(LockManager), WorkerNavigator);
  }
  getters(WorkerNavigator.prototype, extra);
  tag(WorkerNavigator, 'WorkerNavigator');
  return Object.create(WorkerNavigator.prototype);
};
