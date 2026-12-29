// A media source in a dedicated worker plays in an element of a page that was
// given its handle. The two talk through a pair of ports: the page says
// ['open'], ['close'], ['time', t] and ['broken'], the worker ['show', view] and
// ['fail', why]. The bytes of pictures move to the page and stay there, which
// later views name by number.
const HANDLE = $.symbol('media source handle');
class MediaSourceHandle { constructor() { illegal(); } }
tag(MediaSourceHandle, 'MediaSourceHandle');
expose('MediaSourceHandle', MediaSourceHandle);
const makeHandle = port => { const h = Object.create(MediaSourceHandle.prototype); hide(h, HANDLE, { port, used: false }); return h; };
// `hear` gets what comes, `over` is called when the other side is gone.
const sourceTalk = (port, hear, over) => {
  const state = port[PORT];
  state.inner = record => { const [what, value] = deserialize(record).value; hear(what, value); };
  state.notifyClosed = () => queueTask(over);
  startPort(state);
  return {
    say(what, value, moved = []) { if (!state.closed) sendTo(port, [what, value], moved); },
    end() { closePort(state); },
  };
};
const landHandle = port => makeHandle(dock(port));
const sendHandle = (h, i) => {
  const { port, used } = h[HANDLE];
  if (used) notCloned(`MediaSourceHandle at index ${i} has been used as srcObject of media element already, and cannot be transferred.`);
  if (!port) notCloned(`MediaSourceHandle at index ${i} is detached and cannot be transferred.`);
  h[HANDLE].port = null;
  return undock(port);
};

// ------------------------------------------------------------------ in the worker
const handleOf = m => {
  if (m.handle) return m.handle;
  const [near, far] = newPorts();
  let time = 0, broken = false, count = 0, runs = [];
  const link = { time: () => time, broken: () => broken, fail: why => talk.say('fail', why), show(view) {
    const moved = [];
    const frame = f => {
      if (f.sent) return f.sent;
      f.sent = ++count;
      moved.push(f.data.buffer);
      const { shown, decoded, length, key, hidden, data } = f;
      f.data = null;
      return { sent: f.sent, shown, decoded, length, key, hidden, data };
    };
    const now = view.runs.map(run => {
      if (run.sent) return { sent: run.sent };
      const { made, frames, start } = run, old = runs.find(o => o.made === made && o.frames[0] === frames[0]);
      let same = 0;
      while (old && same < old.frames.length && old.frames[same] === frames[same]) same++;
      run.sent = ++count;
      const { codec, w, h, prefix, headers } = made, first = !made.sent;
      made.sent ||= ++count;
      return { sent: run.sent, start, made: first ? { sent: made.sent, codec, w, h, prefix, headers: headers.map(b => b.slice()) } : made.sent, old: old?.sent, same, frames: frames.slice(same).map(frame) };
    });
    runs = view.runs;
    talk.say('show', { ...view, runs: now }, moved);
  } };
  const over = () => { if (m.link === link) closeSource(m); };
  const talk = sourceTalk(near, (what, value) => {
    if (what === 'open') { if (!openSource(m, link)) talk.say('fail', 'decode'); }
    else if (what === 'time') time = value;
    else if (what === 'broken') broken = true;
    else over();
  }, over);
  return m.handle = makeHandle(far);
};
// Only a dedicated worker's sources have one.
K.exposeSourceHandle = () => {
  const { handle } = Object.getOwnPropertyDescriptors({ get handle() { return handleOf(ownSource(this, MediaSource)); } });
  Object.defineProperty(MediaSource.prototype, 'handle', { ...handle, enumerable: true });
};

// ------------------------------------------------------------------ in the page
// What the element attaches to: a source like the ones of its own window.
const farSource = handle => {
  const state = handle[HANDLE], { port } = state;
  if (!port) return null;
  state.port = null;
  let talk = null, frames = new Map(), runs = [], mades = new Map();
  const view = v => {
    runs = v.runs.map(r => {
      if (!r.frames) return runs.find(o => o.sent === r.sent);
      if (typeof r.made === 'object') mades.set(r.made.sent, r.made);
      const before = r.same ? runs.find(o => o.sent === r.old).frames.slice(0, r.same) : [];
      return { sent: r.sent, start: r.start, made: mades.get(typeof r.made === 'object' ? r.made.sent : r.made), film: null,
        frames: before.concat(r.frames.map(f => typeof f === 'object' ? (frames.set(f.sent, f), f) : frames.get(f))) };
    });
    // Only what a view had can come again.
    frames = new Map(runs.flatMap(r => r.frames.map(f => [f.sent, f])));
    return { ...v, runs };
  };
  return {
    open(link) {
      talk = sourceTalk(port, (what, value) => { if (what === 'show') link.show(view(value)); else link.fail(value); }, () => {});
      talk.say('open');
      return true;
    },
    close() { talk?.say('close'); talk?.end(); talk = null; },
    say(what, value) { talk?.say(what, value); },
  };
};
