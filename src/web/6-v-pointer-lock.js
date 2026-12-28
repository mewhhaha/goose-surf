// Pointer lock: one element gets all the mouse's events and how far it moved,
// while its place stays what it was. `locked` holds the element and that place.
const lockSay = type => fire(document, new Event(type));
let unlocks = 0;
const lockedMouse = (p, who, button, others) => {
  const by = movedBy(p), n = p.clickCount === undefined ? 1 : p.clickCount, el = locked.el;
  mouseX = p.x; mouseY = p.y;
  p = { ...p, x:locked.x, y:locked.y };
  if (p.type === 'mouseMoved') {
    fire(el, pointer('pointermove', p, by));
    if (!quiet) fire(el, new MouseEvent('mousemove', mouseInit(p, by)));
  } else if (p.type === 'mousePressed') {
    K.recordActivation();
    who.down = true;
    if (others) fire(el, pointer('pointermove', p));
    else quiet = !fire(el, pointer('pointerdown', p));
    if (!quiet) fire(el, new MouseEvent('mousedown', mouseInit(p, { detail: n })));
  } else if (p.type === 'mouseReleased') {
    K.recordActivation();
    fire(el, pointer(others ? 'pointermove' : 'pointerup', p));
    if (!quiet) fire(el, new MouseEvent('mouseup', mouseInit(p, { detail: n })));
    if (!others) quiet = who.down = false;
    if (n > 0 && $.connected(el)) {
      if (button === 0) K.click(el, pointer('click', p, { detail: n, pressure: 0 }), true);
      else fire(el, pointer('auxclick', p, { detail: n }));
    }
  }
};
const lockPointer = el => {
  // What was going on with the mouse ends here.
  downAt = selecting = null;
  letGo();
  $.press(null);
  for (const who of pointers.values()) if (who.kind !== 'touch') who.next = who.current = null;
  const at = K.lastMouse;
  locked = { el, x: locked?.x ?? at?.x ?? 0, y: locked?.y ?? at?.y ?? 0 };
  K.pointing = true;
};
const unlockPointer = () => {
  if (!locked) return;
  locked = null;
  queueTask(() => lockSay('pointerlockchange'));
};
K.unlockPointer = byPage => { if (locked) { if (byPage) unlocks = 1; unlockPointer(); } };
K.lockedElement = () => locked && locked.el;
K.requestLock = el => new Promise((done, no) => {
  const why = () => {
    if (!$.connected(el) || docOf(el) !== document) return ['WrongDocumentError', 'The root document of this element is not valid for pointer lock.'];
    if (K.sandbox && !K.may('pointer-lock')) return ['SecurityError', 'Blocked pointer lock on an element because the element\'s frame is sandboxed and the \'allow-pointer-lock\' permission is not set.'];
    return null;
  };
  let bad = why();
  // A page that gave the lock back itself can have it again without a new gesture.
  if (!bad && !locked && !unlocks && !K.userActive()) bad = ['NotAllowedError', 'A user gesture is required to request Pointer Lock.'];
  queueTask(() => {
    if (K.left) return;
    bad ||= why();
    if (bad) { no(new DOMException(bad[1], bad[0])); $.checkpoint(); lockSay('pointerlockerror'); return; }
    unlocks = 0;
    lockPointer(el);
    lockSay('pointerlockchange');
    done();
  });
});
mixin(Element, {
  requestPointerLock(options = {}) {
    const bad = why => Promise.reject(new TypeError(`Failed to execute 'requestPointerLock' on 'Element': ${why}`));
    if (!$.isNode(this) || $.kind(this) !== 1) return bad('Illegal invocation');
    if (options !== null && options !== undefined && typeof options !== 'object' && typeof options !== 'function') return bad("The provided value is not of type 'PointerLockOptions'.");
    try { void options?.unadjustedMovement; } catch (e) { return Promise.reject(e); }
    return (K.keeperOf(docOf(this)) || K).requestLock(this);
  },
});
mixin(Document, {
  exitPointerLock() {
    if (!$.isNode(this) || $.kind(this) !== 9) throw new TypeError('Illegal invocation');
    K.keeperOf(this)?.unlockPointer(true);
  },
});
const lockElementGet = {
  get pointerLockElement() {
    const root = fullRoot(this), d = $.kind(root) === 9 ? root : docOf(root), n = (d === document ? K : K.keeperOf(d))?.lockedElement();
    if (!n) return null;
    const to = retarget(n, root);
    return to && $.root(to) === root ? to : null;
  },
};
mixin(Document, lockElementGet);
mixin(ShadowRoot, lockElementGet);
