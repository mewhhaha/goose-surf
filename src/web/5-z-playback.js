// Where media plays apart from its element: picture-in-picture, which here is
// a window that is known of but not drawn, and other devices, of which there
// are none.
const PIP = { el: null, window: null };
class PictureInPictureWindow extends EventTarget {
  constructor() { illegal(); }
  get width() { return navOwn(this, PictureInPictureWindow).w; }
  get height() { return navOwn(this, PictureInPictureWindow).h; }
}
tag(PictureInPictureWindow, 'PictureInPictureWindow');
onHandlers(PictureInPictureWindow.prototype, ['resize']);
subEvent('PictureInPictureEvent', Event, { pictureInPictureWindow: null });
const pipSay = (n, type, w) => fire(n, new G.PictureInPictureEvent(type, { bubbles: true, pictureInPictureWindow: w }));
const PIP_SHOWN = 1024; // in an element's state: it matches :picture-in-picture
const leavePip = () => {
  const { el: n, window: w } = PIP, size = navOwn(w, PictureInPictureWindow);
  size.w = size.h = 0;
  PIP.el = PIP.window = null;
  $.setState(n, $.state(n) & ~PIP_SHOWN);
  pipSay(n, 'leavepictureinpicture', w);
  if (n[MOVIE].attached && !$.connected(n)) K.pauseMedia(n);
};
K.pipLeaves = n => { if (PIP.el === n) queueTask(() => { if (PIP.el === n) leavePip(); }); };
const pipBarred = n => {
  const s = mediaState(n);
  if (s.ready < 1) return 'Metadata for the video element are not loaded yet.';
  if (!s.movie.w) return 'The video element has no video track.';
  return $.attr(n, 'disablepictureinpicture') !== null ? '"disablePictureInPicture" attribute is present.' : '';
};
const inPip = root => {
  let n = PIP.el;
  while (n) {
    const top = $.root(n);
    if (top === root) return n;
    // Out of the tree it still belongs to its document.
    const host = $.kind(top) === 11 ? $.hostOf(top) : null;
    if (!host) return docOf(n) === root ? n : null;
    n = host;
  }
  return null;
};
class VideoPlaybackQuality {
  constructor() { illegal(); }
  get creationTime() { return navOwn(this, VideoPlaybackQuality).at; }
  get totalVideoFrames() { return navOwn(this, VideoPlaybackQuality).total; }
  // A picture that comes late is never decoded here, so nothing is dropped.
  get droppedVideoFrames() { return navOwn(this, VideoPlaybackQuality) && 0; }
  get corruptedVideoFrames() { return navOwn(this, VideoPlaybackQuality) && 0; }
}
tag(VideoPlaybackQuality, 'VideoPlaybackQuality');
Object.defineProperties(G.HTMLVideoElement.prototype, {
  getVideoPlaybackQuality: { value: function getVideoPlaybackQuality() {
    const total = mediaState(this).presented;
    return navMade(VideoPlaybackQuality, { at: K.now(), total });
  }, writable: true, enumerable: true, configurable: true },
  webkitDecodedFrameCount: { get() { return mediaState(this).presented; }, enumerable: true, configurable: true },
  webkitDroppedFrameCount: { get() { return mediaState(this) && 0; }, enumerable: true, configurable: true },
  requestPictureInPicture: { value: async function requestPictureInPicture() {
    const refuse = (name, why) => { throw new DOMException(`Failed to execute 'requestPictureInPicture' on 'HTMLVideoElement': ${why}`, name); };
    const barred = pipBarred(this);
    if (barred) refuse('InvalidStateError', barred);
    if (!K.consumeActivation() && !PIP.el) refuse('NotAllowedError', 'Must be handling a user gesture if there isn\'t already an element in Picture-in-Picture.');
    if (PIP.el === this) return PIP.window;
    await new Promise(queueTask);
    const late = pipBarred(this);
    if (late) refuse('InvalidStateError', late);
    if (PIP.el === this) return PIP.window;
    if (PIP.el) leavePip();
    const { w, h } = this[MOVIE].movie;
    const window = Object.setPrototypeOf(new EventTarget(), PictureInPictureWindow.prototype);
    navMade(PictureInPictureWindow, { w: 320, h: Math.max(1, Math.round(320 * h / w)) }, window);
    PIP.el = this;
    PIP.window = window;
    $.setState(this, $.state(this) | PIP_SHOWN);
    pipSay(this, 'enterpictureinpicture', window);
    return window;
  }, enumerable: true, configurable: true, writable: true },
});
onHandlers(G.HTMLVideoElement.prototype, ['enterpictureinpicture', 'leavepictureinpicture']);
Object.defineProperties(G.Document.prototype, {
  pictureInPictureEnabled: { get() { return !docInfo(this); }, enumerable: true, configurable: true },
  exitPictureInPicture: { value: async function exitPictureInPicture() {
    if (!PIP.el) throw new DOMException("Failed to execute 'exitPictureInPicture' on 'Document': There is no Picture-in-Picture element in this document.", 'InvalidStateError');
    const n = PIP.el;
    await new Promise(queueTask);
    if (PIP.el === n) leavePip();
  }, enumerable: true, configurable: true, writable: true },
});

const REMOTE = $.symbol('remote playback');
class RemotePlayback extends EventTarget {
  constructor() { illegal(); }
  get state() { navOwn(this, RemotePlayback); return 'disconnected'; }
  async watchAvailability(callback) {
    const s = navOwn(this, RemotePlayback);
    need(1, arguments, "'watchAvailability' on 'RemotePlayback'");
    if (typeof callback !== 'function') throw new TypeError("Failed to execute 'watchAvailability' on 'RemotePlayback': parameter 1 is not of type 'Function'.");
    s.sure();
    const id = ++s.last;
    s.watchers.set(id, callback);
    queueTask(() => { if (s.watchers.get(id) === callback) try { callback.call(this, false); } catch (e) { report(e); } });
    return id;
  }
  async cancelWatchAvailability(id) {
    const s = navOwn(this, RemotePlayback);
    s.sure();
    if (id === undefined) s.watchers.clear();
    else if (!s.watchers.delete(toLong(id))) throw new DOMException('A callback with the given id is not found.', 'NotFoundError');
  }
  async prompt() {
    const s = navOwn(this, RemotePlayback);
    s.sure();
    if (s.gone()) throw new DOMException('The context is gone.', 'InvalidAccessError');
    if (!K.consumeActivation()) throw new DOMException('RemotePlayback::prompt() requires user gesture.', 'InvalidAccessError');
    throw new DOMException('No remote playback devices found.', 'NotFoundError');
  }
}
tag(RemotePlayback, 'RemotePlayback');
onHandlers(RemotePlayback.prototype, ['connecting', 'connect', 'disconnect']);
Object.defineProperty(G.HTMLMediaElement.prototype, 'remote', { get() {
  if (!(this instanceof HTMLMediaElement)) throw new TypeError('Illegal invocation');
  return this[REMOTE] || hide(this, REMOTE, navMade(RemotePlayback, {
    watchers: new Map(), last: 0, gone: () => !docOf(this).defaultView,
    sure: () => { if ($.attr(this, 'disableremoteplayback') !== null) throw new DOMException('disableRemotePlayback attribute is present.', 'InvalidStateError'); },
  }, Object.setPrototypeOf(new EventTarget(), RemotePlayback.prototype)));
}, enumerable: true, configurable: true });
