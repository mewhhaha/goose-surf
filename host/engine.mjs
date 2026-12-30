// One engine process: the sandboxed program that runs a page. It reads JSON
// lines and writes JSON lines, each input line answered by some output and
// then an {"idle": ms} line.
import { Process } from './process.mjs';

// A page that does not answer for this long is stuck.
const STUCK_MS = 60_000;
const IDLE_NEG1 = Object.freeze({ idle: -1 });
const IDLE_0 = Object.freeze({ idle: 0 });
const COMMITTED_TRUE = Object.freeze({ committed: true });
// V8 has no longer strings, and ends the whole host when its heap is full. The
// weight is counted as in src/ks_host_io.goose, where less fits.
const LINE_MAX = 536870888;
const WEIGHT_MAX = 4e9;
const EXPR_HANDLES = new Map();
// What a page posts with bytes behind it, and the property that gets them.
const RAW_POSTS = new Map([['workerMessage', 'bytes'], ['workerSays', 'bytes'], ['port', 'bytes'], ['broadcast', 'bytes'], ['fetch', 'body'], ['socketSend', 'bytes'], ['ask', 'bytes']]);
const RAW_MAX = 2 ** 27; // the line and its bytes, as in src/ks_host_io.goose

const tooHeavy = line => {
  // No byte adds more than 130.
  if (line.length < WEIGHT_MAX / 130) return false;
  let weight = line.length * 2, quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === 92) i++; // a backslash
      else if (c === 34) quoted = false;
    } else if (c === 34) { quoted = true; weight += 32; }
    else if (c === 91 || c === 123) weight += 128; // [ or {
    else if (c === 44) weight += 17;
  }
  return weight > WEIGHT_MAX;
};

function _onProcessData(chunk, raw) {
  const e = this._engine;
  if (e !== null && this === e._process) e._receive(chunk, raw);
}
function _onProcessExit() {
  const e = this._engine;
  if (e !== null && this === e._process) e._crashed();
}

export class Engine {
  get owner() { return this; }
  _process = null;
  _program = null;
  _assets = null;
  _lazy = false;
  _lazyCommit = null;
  _suppressLifecycle = 0;
  _used = false; // has the process had a document?
  _after = null; // what comes after the document that is there now, from its commit on
  _pending = new Map();
  _nextId = 0;
  _owed = 0; // lines sent whose idle line has not come back
  _onIdle = null;
  _timer = null;
  _watchdog = null;
  _deadline = 0;
  _onWatchdog = () => {
    this._watchdog = null;
    if (this._owed <= 0 || this._dialogOpen || this._exited) return;
    const rem = this._deadline - Date.now();
    if (rem > 0) {
      this._watchdog = setTimeout(this._onWatchdog, rem);
      this._watchdog?.unref?.();
    } else {
      this._crashed();
    }
  };
  _tail = [];
  _tailSize = 0;
  _head = null; // a line whose bytes are still coming in
  _missing = 0; // how many of them
  _exited = false;
  _dialogOpen = false;
  _commits = []; // {last, slot, keep}: the last call sent before each commit under way
  _released = false;
  _moved = new Map(); // places that popups have left -> their old seats
  _popups = new Set();
  _seats = new Map(); // place -> Seat
  _about = 0; // the place that the lines coming in are about
  _frame = null;
  onevent = () => {};
  onexit = () => {};

  constructor(program, assets, { lazy = false } = {}) {
    this._program = program;
    this._assets = assets;
    this._lazy = lazy;
    // Fork and confine a virgin uncommitted engine immediately so sandbox
    // setup overlaps target attachment, viewport config, and HTTP fetches,
    // while still deferring the initial about:blank commit until needed.
    this._renew();
  }
  _renew() {
    this._process?.kill();
    const child = new Process(this._program, this._assets, false);
    this._process = child;
    this._used = false;
    this._tail = [];
    this._tailSize = 0;
    this._head = null;
    this._owed = this._about = 0;
    this._suppressLifecycle = 0;
    child._engine = this;
    child.on('data', _onProcessData);
    child.on('exit', _onProcessExit);
  }
  get isLazy() { return this._lazy; }
  updateLazy(fn) { if (this._lazyCommit) fn(this._lazyCommit); }
  _materialize(flushBlank = true) {
    if (!this._lazy) return;
    this._lazy = false;
    if (!this._process) this._renew();
    if (flushBlank && this._lazyCommit) {
      const pending = this._lazyCommit;
      this._lazyCommit = null;
      this._commits.push({ last: this._nextId, slot: 0 });
      this._send(pending);
    } else {
      this._lazyCommit = null;
    }
  }
  _crashed() {
    if (this._exited) return;
    this._end('Target crashed');
    for (const seat of this._seats.values()) seat.onexit();
    if (!this._released) this.onexit();
  }
  _end(why) {
    this._exited = true;
    clearTimeout(this._timer);
    clearTimeout(this._watchdog);
    this._timer = null;
    this._watchdog = null;
    this._lazy = false;
    this._lazyCommit = null;
    this._suppressLifecycle = 0;
    this._process?.kill();
    for (const { reject } of this._pending.values()) reject(new Error(why));
    this._pending.clear();
  }

  // Events from a script can arrive before its synchronous CDP reply.
  // Wait for this command's idle marker, not later commands or promises
  // that may remain pending until the old document goes away.
  afterTurn(f) {
    if (this._owed) (this._onIdle ??= []).push(f);
    else setImmediate(f);
  }

  // Runs a CDP method in the page.
  call(method, params = {}, r = 0) {
    if (this._exited) return Promise.reject(new Error('Target crashed'));
    if (this._lazy) this._materialize(true);
    const id = ++this._nextId;
    return new Promise((resolve, reject) => {
      this._pending.set(id, { resolve, reject, r });
      this._send(r ? { t: 'cdp', id, place: r, method, params } : { t: 'cdp', id, method, params });
    });
  }
  // Runs a pause-safe inspection command while the engine is blocked in host_pause.
  // Does not increment _owed because host_pause replies without an idle marker.
  callWhilePaused(method, params = {}, r = 0) {
    if (this._exited) return Promise.reject(new Error('Target crashed'));
    if (this._lazy) this._materialize(true);
    const id = ++this._nextId;
    return new Promise((resolve, reject) => {
      this._pending.set(id, { resolve, reject, r });
      this._write(r ? { t: 'cdp', paused: true, id, place: r, method, params } : { t: 'cdp', paused: true, id, method, params });
    });
  }
  // `t` must stay the first key of every line: the engine looks for it there.
  commit(message) {
    if (this._exited) return;
    if (this._lazy) {
      if (!this._lazyCommit && message.url === 'about:blank' && !message.html && !message.keep &&
          !message.opts?.opener && !message.scripts?.length && !message.worldScripts?.length) {
        this._lazyCommit = { t: 'commit', ...message };
        const ctx = message.ctx;
        setImmediate(() => {
          if (this._exited || !this._lazy || this._lazyCommit?.ctx !== ctx) return;
          // A listener can materialize the blank synchronously. Suppress only
          // the events already delivered when the engine starts reporting.
          this._suppressLifecycle = 1;
          this.onevent({ lifecycle: 'DOMContentLoaded', ctx });
          if (this._exited || !this._lazy || this._lazyCommit?.ctx !== ctx) return;
          this._suppressLifecycle |= 2;
          this.onevent({ lifecycle: 'load', ctx });
        });
        return;
      }
      // First real navigation replaces the untouched blank document directly
      // without ever spawning and killing an initial about:blank process.
      this._materialize(false);
    }
    this._suppressLifecycle = 0;
    this._commits.push({ last: this._nextId, slot: 0 });
    this._send({ t: 'commit', ...message });
  }
  // Every document has a process of its own: the next one gets its when this
  // one has seen to what it was sent.
  _turn() {
    if (!this._after || this._owed > 0 || this._exited) return;
    const after = this._after;
    this._after = null;
    this._renew();
    for (const message of after) this._send(message);
  }
  // A document in a frame of the engine's page. `place` in a line says which.
  get hasScripts() { return !this._exited && !this._released; }
  get hasPopups() { return this._popups.size > 0; }
  seat(place, popup = false) {
    if (this._lazy) this._materialize(true);
    if (popup) this._popups.add(place);
    const seat = new Seat(this, place, message => {
      if (message.t === 'enter') this._commits.push({ last: this._nextId, slot: place });
      if (message.t === 'leave') { this._drop(p => p.r === place, 'Cannot find context with specified id'); if (this._seats.get(place) === seat) this._seats.delete(place); }
      if (message.t === 'leave' && this._popups.delete(place)) {
        if (this._released && !this.hasPopups) {
          this._end('Target closed');
          return;
        }
        if (seat.onlateclose) this._moved.set(place, seat);
      }
      if (!this._exited) this._send(message);
    });
    this._seats.set(place, seat);
    this._moved.delete(place);
    return seat;
  }
  _drop(which, why) { for (const [id, p] of this._pending) if (which(p, id)) { this._pending.delete(id); p.reject(new Error(why)); } }
  fetched(id, r) {
    if (this._exited) return;
    if (this._lazy) {
      if (id === -1 && r && typeof r === 'object' && Object.keys(r).length === 1 && 'offline' in r) {
        if (this._lazyCommit) this._lazyCommit.opts.offline = r.offline;
        return;
      }
      this._materialize(true);
    }
    this._send({ t: 'fetched', id, r });
  }
  fetchedFast200(id, handle, flags, statusText, asked, hdrMs, endMs, encoded, decoded, proto, mime, encoding, server, urlJson, headersList, body) {
    if (this._exited) return true;
    if (this._lazy) this._materialize(true);
    if (this._after !== null) return false;
    const proc = this._process;
    if (!proc || !proc.writeFetchedFast200) return false;
    const f = (this._owed > 0 && id > 0 ? 1 : 0) | flags;
    if (proc.writeFetchedFast200(handle, id, -1, f, statusText, asked, hdrMs, endMs, encoded, decoded, proto, mime, encoding, server, urlJson, headersList, body) < 0) return false;
    this._used = true;
    this._owed++;
    if (this._timer !== null) { clearTimeout(this._timer); this._timer = null; }
    if (this._owed === 1) this._guard();
    return true;
  }
  _fetchedFast200Place(id, place, handle, flags, statusText, asked, hdrMs, endMs, encoded, decoded, proto, mime, encoding, server, urlJson, headersList, body) {
    if (this._exited) return true;
    if (this._lazy) this._materialize(true);
    if (this._after !== null) return false;
    const proc = this._process;
    if (!proc || !proc.writeFetchedFast200) return false;
    const f = (this._owed > 0 && id > 0 ? 1 : 0) | flags;
    if (proc.writeFetchedFast200(handle, id, place, f, statusText, asked, hdrMs, endMs, encoded, decoded, proto, mime, encoding, server, urlJson, headersList, body) < 0) return false;
    this._used = true;
    this._owed++;
    if (this._timer !== null) { clearTimeout(this._timer); this._timer = null; }
    if (this._owed === 1) this._guard();
    return true;
  }
  // A message for a script: {[name]: m}, whose bytes nobody reads on the way.
  message(name, { bytes, ...m }) {
    if (bytes instanceof Buffer) this.pass(`{${JSON.stringify(name)}:${JSON.stringify(m)},"raw":"bytes","buffer":true}`, bytes);
    else this.fetched(-1, { [name]: m });
  }
  // Like fetched(...) with an answer that is JSON already, and bytes for
  // the property that it names. There can be thousands of these.
  pass(json, bytes, id = -1, place = '') {
    if (this._exited) return;
    if (this._lazy) this._materialize(true);
    this._send({ t: 'fetched', line: `{"t":"fetched",${place}"id":${id},"r":${json}}`, bytes });
  }
  answerDialog(accept, text) {
    this._dialogOpen = false;
    this._write(accept ? { t: 'dialog', accept: true, text: text ?? '' } : { t: 'dialog', accept: false });
    this._guard();
  }
  kill() {
    // A popup can outlive its opener. Retire only the primary realm and
    // release the process when the last independent top-level seat leaves.
    if (!this.hasPopups || this._exited) { this._end('Cannot find context with specified id'); return; }
    this._released = true;
    this._drop(p => !p.r, 'Inspected target navigated or closed');
    this.onevent = () => {};
    this._send({t:'leave',place:0});
  }

  _send(message) {
    if (this._after || message.t === 'commit' && this._used) { message.bytes?.keep?.(); (this._after ??= []).push(message); this._turn(); return; }
    this._used = true;
    // When responses are queued behind an earlier turn, let the page
    // service a bounded group before sampling timers and rendering.
    if (this._owed && message.t === 'fetched' && message.id > 0 &&
        (message.r.status !== undefined || message.r.error !== undefined)) message.burst = true;
    this._owed++;
    if (this._timer !== null) { clearTimeout(this._timer); this._timer = null; }
    this._write(message);
    // Queuing more work cannot extend the current command's deadline.
    // Progress reports and dialog completion restart the clock.
    if (this._owed === 1) this._guard();
  }
  _write(message) {
    if (this._exited) return;
    if (message.line) { this._process.writeFetchedRaw(message.line, message.bytes); return; }
    if ((message.t === 'commit' || message.t === 'enter') && message._rawHtml) {
      const { html: _h, _rawHtml, ...crest } = message;
      if (this._process.writeCommitHtmlRaw &&
          this._process.writeCommitHtmlRaw(JSON.stringify(crest), _rawHtml.bytes, !!message.opts?.documentStream)) return;
      const dec = new TextDecoder('utf-8').decode(_rawHtml);
      this._process.writeLine(JSON.stringify({ ...crest, html: dec }));
      return;
    }
    if (message.t === 'fetched' && message.r) {
      const r = message.r;
      if (r._bodyHandle && this._process.writeFetchedCached) {
        const handle = r._bodyHandle;
        const body = r.body, drop = r._bodyDrop, fb = r._bodyFallback;
        const getBody = r._getBody, recache = r._recache, onEvict = r._onEvict, afterSend = r._afterSend;
        r.body = r._bodyHandle = r._bodyDrop = r._bodyFallback = r._getBody = r._recache = r._onEvict = r._afterSend = undefined;
        const env = { t: 'fetched', id: message.id };
        if (message.place !== undefined) env.place = message.place;
        if (message.burst) env.burst = true;
        env.r = r;
        let envJson;
        if (this._process.writeFetchedCachedObj) {
          const rc = this._process.writeFetchedCachedObj(handle, env);
          if (rc >= 0) { if (drop) drop.dropInitialRaw(); else if (afterSend) afterSend(); return; }
          if (rc === -9) {
            envJson = JSON.stringify(env);
            if (this._process.writeFetchedCached(handle, envJson)) { if (drop) drop.dropInitialRaw(); else if (afterSend) afterSend(); return; }
          }
        } else {
          envJson = JSON.stringify(env);
          if (this._process.writeFetchedCached(handle, envJson)) { if (drop) drop.dropInitialRaw(); else if (afterSend) afterSend(); return; }
        }
        if (fb) fb.r.bytes._textHandle = undefined;
        else if (onEvict) onEvict();
        const h2 = fb ? fb.net._recacheTextBody(fb) : (recache ? recache() : 0);
        if (h2 > 0) {
          if (this._process.writeFetchedCachedObj && this._process.writeFetchedCachedObj(h2, env) >= 0) { if (drop) drop.dropInitialRaw(); else if (afterSend) afterSend(); return; }
          if (this._process.writeFetchedCached(h2, envJson ?? JSON.stringify(env))) { if (drop) drop.dropInitialRaw(); else if (afterSend) afterSend(); return; }
        }
        const mat = fb ? fb.net._getTextBody(fb) : (getBody ? getBody() : body);
        if (drop) drop.dropInitialRaw(); else if (afterSend) afterSend();
        r.body = mat;
        if (this._process.writeJson) this._process.writeJson(env);
        else this._process.writeLine(JSON.stringify(env));
        return;
      }
      if (r.raw) {
        const bytes = r._rawBytes;
        r._rawBytes = undefined;
        if (bytes.length >= 256) { this._process.writeFetchedRaw(JSON.stringify(message), bytes); return; }
        r[r.raw] = bytes.toString('latin1');
        r.raw = undefined;
      }
      if (message.id === -1 && r.documentStream !== undefined && r._rawBytes) {
        if (message.place === undefined && !message.burst &&
            this._process.writeDocumentStreamRaw &&
            this._process.writeDocumentStreamRaw(r.documentStream, r._rawBytes.bytes, !!r.end)) return;
        const text = new TextDecoder('utf-8').decode(r._rawBytes);
        if (message.place === undefined && !message.burst && text.length >= 256 &&
            this._process.writeDocumentStream &&
            this._process.writeDocumentStream(r.documentStream, text, !!r.end)) return;
        const { _rawBytes, ...rrest } = r;
        this._process.writeLine(JSON.stringify({ ...message, r: { ...rrest, text } }));
        return;
      }
      if (message.id === -1 && r.documentStream !== undefined && typeof r.text === 'string' &&
          r.text.length >= 256 && message.place === undefined && !message.burst && this._process.writeDocumentStream) {
        if (this._process.writeDocumentStream(r.documentStream, r.text, !!r.end)) return;
      }
    } else if (message.t === 'cdp' && message.method === 'Runtime.evaluate' && message.params &&
               this._process.writeCdpExprCached) {
      if (typeof message.params._ksExpr === 'number') {
        const h = message.params._ksExpr;
        const { _ksExpr, ...prest } = message.params;
        const env = { t: 'cdp', ...(message.paused ? { paused: true } : {}), id: message.id, ...(message.place !== undefined ? { place: message.place } : {}), method: message.method, params: prest };
        if (this._process.writeCdpExprCached(h, JSON.stringify(env))) return;
        const raw = typeof Process !== 'undefined' && Process.readCachedExpr ? Process.readCachedExpr(h) : null;
        if (typeof raw === 'string') {
          this._process.writeLine(JSON.stringify({ ...env, params: { ...prest, expression: raw } }));
          return;
        }
      } else if (typeof message.params.expression === 'string' && message.params.expression.length >= 4096 &&
                 typeof Process !== 'undefined' && Process.cacheBody) {
        const expr = message.params.expression;
        let h = EXPR_HANDLES.get(expr);
        if (h === undefined) {
          h = Process.cacheBody(expr, false) || -1;
          if (EXPR_HANDLES.size >= 16) EXPR_HANDLES.clear();
          EXPR_HANDLES.set(expr, h);
        }
        if (h > 0) {
          const { expression, ...prest } = message.params;
          const env = { t: 'cdp', ...(message.paused ? { paused: true } : {}), id: message.id, ...(message.place !== undefined ? { place: message.place } : {}), method: message.method, params: prest };
          if (this._process.writeCdpExprCached(h, JSON.stringify(env))) return;
          EXPR_HANDLES.delete(expr);
        }
      }
    }
    if (this._process.writeJson) this._process.writeJson(message);
    else this._process.writeLine(JSON.stringify(message));
  }
  _guard() {
    if (this._owed > 0 && !this._dialogOpen && !this._exited) {
      this._deadline = Date.now() + STUCK_MS;
      if (this._watchdog === null) {
        this._watchdog = setTimeout(this._onWatchdog, STUCK_MS);
        this._watchdog?.unref?.();
      }
    }
  }

  _receive(chunk, raw) {
    if (raw !== undefined) { this._rawLine(chunk, raw); return; }
    if (chunk === -1) { this._line(IDLE_NEG1); return; }
    if (chunk === 0) { this._line(IDLE_0); return; }
    if (chunk === true) { this._line(COMMITTED_TRUE); return; }
    if (typeof chunk === 'string') {
      if (chunk === '{"idle":-1}') { this._line(IDLE_NEG1); return; }
      if (chunk === '{"idle":0}') { this._line(IDLE_0); return; }
      if (chunk === '{"committed":true}') { this._line(COMMITTED_TRUE); return; }
      this._line(JSON.parse(chunk));
      return;
    }
    // The native driver already parsed the engine's JSON object or special reply.
    if (chunk && typeof chunk.subarray !== 'function') { this._line(chunk); return; }
    let from = 0;
    for (;;) {
      if (this._head !== null) {
        const part = chunk.subarray(from, from + this._missing);
        this._tail.push(part);
        from += part.length;
        this._missing -= part.length;
        if (this._missing) return;
        const head = this._head, bytes = this._tail.length === 1 ? part : Buffer.concat(this._tail);
        this._head = null;
        this._tail = [];
        try { this._rawLine(head, bytes); } catch (error) { console.error('Uncaught', error?.stack ?? error); }
        continue;
      }
      const at = chunk.indexOf(10, from);
      if (at < 0) break;
      this._tail.push(chunk.subarray(from, at));
      const line = this._tail.length === 1 ? this._tail[0] : Buffer.concat(this._tail);
      this._tail = [];
      this._tailSize = 0;
      from = at + 1;
      if (line.length > LINE_MAX || tooHeavy(line)) { this._crashed(); return; }
      if (line[0] === 35) { // "#B <length> <line>", then as many bytes
        const length = /^#B (\d{1,10}) /.exec(line.toString('latin1', 0, 16));
        if (!length || line.length + 1 + +length[1] > RAW_MAX) { this._crashed(); return; }
        this._head = line.toString('utf8', length[0].length);
        this._missing = +length[1];
        continue;
      }
      // A bad line must not take those after it along.
      if (line.length) try { this._line(JSON.parse(line.toString())); } catch (error) { console.error('Uncaught', error?.stack ?? error); }
    }
    if (from < chunk.length) {
      this._tail.push(chunk.subarray(from));
      this._tailSize += chunk.length - from;
      if (this._tailSize > LINE_MAX) this._crashed();
    }
  }
  // Only what may carry bytes gets them. Any other line isn't from our engine.
  _rawLine(head, bytes) {
    let m = null;
    try { m = JSON.parse(head); } catch {}
    const name = RAW_POSTS.get(m?.post);
    if (!name || !m.data || typeof m.data !== 'object') { this._crashed(); return; }
    // An upload can take longer than this event.
    if (m.post === 'fetch' || m.post === 'socketSend') bytes.keep?.();
    m.data[name] = bytes;
    this._line(m);
  }
  _scheduleTick(ms) {
    this._timer = setTimeout(() => this._send({ t: 'tick' }), Math.min(ms, 2 ** 31 - 1));
  }
  _onCommitted() {
    // Even a detached frame consumes its own queue entry. Otherwise the
    // next navigation would cancel calls in the wrong document.
    const { last, slot } = this._commits.shift() ?? { last: 0, slot: 0 };
    this._drop((p, id) => id <= last && (!slot || (p.r === slot)), 'Inspected target navigated or closed');
  }
  _line(m) {
    if (this._exited) return;
    if (m.idle !== undefined) {
      this._owed--;
      if (this._onIdle) {
        for (const f of this._onIdle) setImmediate(f);
        this._onIdle = null;
      }
      if (this._owed > 0) this._guard();
      if (this._timer !== null) { clearTimeout(this._timer); this._timer = null; }
      if (this._after) { this._turn(); return; }
      if (m.idle >= 0 && this._owed <= 0) {
        // A message backlog is runnable now. The asynchronous round trip
        // through the page process already yields to the rest of the host.
        if (m.idle === 0) this._send({ t: 'tick' });
        else this._scheduleTick(m.idle);
      }
      return;
    }
    if (m.post !== undefined) {
      const target = this._about ? this._seats.get(this._about) : this;
      if (this._after || !target) {
        if (!this._after && m.post === 'close') this._moved.get(this._about)?.onlateclose?.();
        return;
      }
      target.onevent(m);
      return;
    }
    // Associate the small raster report with its request. The native driver
    // can still forward a large image without reading its base64 into JS.
    if (m.raster !== undefined) {
      const p = this._pending.get(m.raster);
      if (p) p.raster = m;
      return;
    }
    if (m.id !== undefined) {
      const p = this._pending.get(m.id);
      if (!p) return;
      this._pending.delete(m.id);
      if (m.error) p.reject(Object.assign(new Error(m.error.message), { code: m.error.code }));
      else {
        if (p.raster) Object.defineProperty(m.result, 'raster', {value:p.raster});
        p.resolve(m.result);
      }
      return;
    }
    if (m.realm !== undefined) { this._about = m.realm; return; }
    if (m.committed !== undefined) {
      this._onCommitted();
      return;
    }
    // A replacement document is already installed in the host while the
    // old process finishes its pending commands. Drain replies above, but
    // never attach old frame requests or lifecycle events to the new page.
    const target = this._about ? this._seats.get(this._about) : this;
    if (this._after || !target) {
      // Synchronous host calls still need an answer before the old process
      // can reach idle, even when their frame has already been detached.
      if (m.dialog) this.answerDialog(false, m.dialog === 'sync' ? '{}' : '');
      // A window can be closed just before the script that does so hears
      // that it has moved to another process.
      else if (!this._after && m.post === 'close') this._moved.get(this._about)?.onlateclose?.();
      return;
    }
    if (this._suppressLifecycle && !this._about && m.lifecycle) {
      if (m.lifecycle === 'DOMContentLoaded' && (this._suppressLifecycle & 1)) {
        this._suppressLifecycle &= ~1;
        return;
      }
      if (m.lifecycle === 'load' && (this._suppressLifecycle & 2)) {
        this._suppressLifecycle &= ~2;
        return;
      }
    }
    if (m.dialog) { this._dialogOpen = true; this._guard(); }
    target.onevent(m);
  }
}

// A document that shares the engine of the document its frame is in.
class Seat {
  get owner() { return this._engine; }
  _engine;
  _place;
  _send;
  _frame = null;
  onevent = () => {};
  onlateclose = null; // for a popup, while it has a window
  onexit = () => {};
  constructor(engine, place, send) { this._engine = engine; this._place = place; this._send = send; }
  call(method, params) { return this._engine.call(method, params, this._place); }
  callWhilePaused(method, params) { return this._engine.callWhilePaused(method, params, this._place); }
  commit(message) { this._send({ t: 'enter', place: this._place, ...message }); }
  fetched(id, r) { this._send({ t: 'fetched', place: this._place, id, r }); }
  fetchedFast200(id, handle, flags, statusText, asked, hdrMs, endMs, encoded, decoded, proto, mime, encoding, server, urlJson, headersList, body) {
    return this._engine._fetchedFast200Place(id, this._place, handle, flags, statusText, asked, hdrMs, endMs, encoded, decoded, proto, mime, encoding, server, urlJson, headersList, body);
  }
  message = Engine.prototype.message;
  pass(json, bytes, id) { this._engine.pass(json, bytes, id, `"place":${this._place},`); }
  answerDialog(accept, text) { this._engine.answerDialog(accept, text); }
  seat(place) { return this._engine.seat(place); }
  kill() { this._send({ t: 'leave', place: this._place }); }
}
// The answer to what a page asked. Bytes that are all of it go as they are.
export const sendAnswer = (engine, id, r) => {
  if (r?.value?.bytes instanceof Buffer) engine.pass('{"answer":{"value":{"bytes":true}},"raw":"bytes","buffer":true}', r.value.bytes, id);
  else engine.fetched(id, { answer: r });
};
export const matchesTargetFilter = (filter, type) => {
  if (!Array.isArray(filter)) return true;
  for (const entry of filter) {
    if (!entry || typeof entry !== 'object') continue;
    if (entry.type === undefined || entry.type === type) return !entry.exclude;
  }
  return false;
};
export const DebugSupport = {
  scriptMetrics(text, url, line = 1) {
    // Match the VM's last sourceURL in the bounded suffix. This is
    // debugger metadata only, independent of the worker's load URL.
    let label;
    for (const match of text.slice(-512).matchAll(/(?:^|;)[ \t]*\/\/# sourceURL=(\S+)[ \t]*$/gm))
      label = match[1];
    const startLine = Math.max(0, (line || 1) - 1);
    let endLine = startLine, endColumn = 0;
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      if (c === 13 || c === 10 || c === 8232 || c === 8233) {
        if (c === 13 && text.charCodeAt(i + 1) === 10) i++;
        endLine++;
        endColumn = 0;
      } else endColumn++;
    }
    return { url: label || url || '', hasSourceURL: !!label, startLine, startColumn: 0, endLine, endColumn, length: text.length };
  },
  serialFor(scriptId, base) {
    const s = String(scriptId ?? '');
    const prefix = base + '.';
    if (s.startsWith(prefix)) {
      const n = Number(s.slice(prefix.length));
      return Number.isInteger(n) && n > 0 ? -n : 0;
    }
    const n = Number(s);
    return Number.isInteger(n) && n > 0 ? n : 0;
  },
  fixStackTrace(st, base) {
    for (let cur = st; cur; cur = cur.parent) {
      if (!Array.isArray(cur.callFrames)) continue;
      for (const f of cur.callFrames) {
        if (typeof f.scriptId === 'string' && f.scriptId.startsWith('-')) {
          f.scriptId = base + '.' + f.scriptId.slice(1);
        }
      }
    }
  },
  isBlackboxed(state, top, rawFrame) {
    if (!state || !top) return false;
    if (!top.url && state.skipAnonymous) return true;
    if (top.url && state.patterns.some(pattern => pattern.test(top.url))) return true;
    const points = state.ranges.get(top.location.scriptId);
    if (!points) return false;
    const compare = (a, b) => a.lineNumber - b.lineNumber || a.columnNumber - b.columnNumber;
    for (let i = 0; i < points.length; i += 2) {
      if (compare(points[i], rawFrame?.begin || top.location) > 0) break;
      if (!points[i + 1] || compare(points[i + 1], rawFrame?.end || top.location) >= 0) return true;
    }
    return false;
  },
  // Location uniqueness belongs to one Debugger agent. The underlying VM
  // can share a PC between clients with entirely different conditions.
  breakpoint(breakpoints, sessionId, id, p, location) {
    const {lineNumber, columnNumber = 0} = location ?? p;
    if (!Number.isInteger(lineNumber) || lineNumber < 0 ||
        !Number.isInteger(columnNumber) || columnNumber < 0) throw new Error('Invalid breakpoint location');
    const bp = {id, sessionId, lineNumber, columnNumber, condition: p.condition || '', resolved: new Map()};
    if (location) bp.scriptId = location.scriptId;
    else {
      const keys = ['url', 'urlRegex', 'scriptHash'].filter(k => p[k] !== undefined);
      if (keys.length !== 1 || typeof p[keys[0]] !== 'string')
        throw new Error('Either url or urlRegex or scriptHash must be specified.');
      const key = keys[0];
      bp[key] = key === 'urlRegex' ? new RegExp(p[key]) : p[key];
    }
    for (const prev of breakpoints.values()) {
      if (prev.sessionId === sessionId && prev.lineNumber === lineNumber &&
          prev.columnNumber === columnNumber && prev.scriptId === bp.scriptId &&
          prev.url === bp.url && prev.urlRegex?.source === bp.urlRegex?.source &&
          prev.scriptHash === bp.scriptHash) throw new Error('Breakpoint at specified location already exists.');
    }
    return bp;
  },
  pauseFor(params, breakpoints, sessionId) {
    return {...params, hitBreakpoints: params.hitBreakpoints.filter(id => breakpoints.get(id)?.sessionId === sessionId)};
  },
  matchesBreakpoint(bp, params) {
    if (bp.scriptHash !== undefined && bp.scriptHash !== params.hash) return false;
    if (bp.url !== undefined && bp.url !== params.url) return false;
    if (bp.urlRegex !== undefined && !bp.urlRegex.test(params.url || '')) return false;
    return true;
  },
};
export { Seat };
