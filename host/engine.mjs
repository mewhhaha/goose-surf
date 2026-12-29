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
const RAW_POSTS = new Map([['workerMessage', 'bytes'], ['workerSays', 'bytes'], ['port', 'bytes'], ['broadcast', 'bytes'], ['fetch', 'body'], ['socketSend', 'bytes']]);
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

export class Engine {
  get owner() { return this; }
  #process = null;
  #program;
  #assets;
  #lazy = false;
  #lazyCommit = null;
  #suppressLifecycle = 0;
  #renew;
  #used = false; // has the process had a document?
  #after = null; // what comes after the document that is there now, from its commit on
  #pending = new Map();
  #nextId = 0;
  #owed = 0; // lines sent whose idle line has not come back
  #onIdle = null;
  #timer = null;
  #watchdog = null;
  #deadline = 0;
  #onWatchdog = () => {
    this.#watchdog = null;
    if (this.#owed <= 0 || this.#dialogOpen || this.#exited) return;
    const rem = this.#deadline - Date.now();
    if (rem > 0) {
      this.#watchdog = setTimeout(this.#onWatchdog, rem);
      this.#watchdog?.unref?.();
    } else {
      this.#crashed();
    }
  };
  #tail = [];
  #tailSize = 0;
  #head = null; // a line whose bytes are still coming in
  #missing = 0; // how many of them
  #exited = false;
  #dialogOpen = false;
  #commits = []; // {last, slot, keep}: the last call sent before each commit under way
  #released = false;
  #moved = new Map(); // places that popups have left -> their old seats
  #popups = new Set();
  #seats = new Map(); // place -> Seat
  #about = 0; // the place that the lines coming in are about
  onevent = () => {};
  onexit = () => {};

  constructor(program, assets, { lazy = false } = {}) {
    this.#program = program;
    this.#assets = assets;
    this.#renew = () => {
      this.#process?.kill();
      const child = new Process(this.#program, this.#assets, false);
      this.#process = child;
      this.#used = false;
      this.#tail = [];
      this.#tailSize = 0;
      this.#head = null;
      this.#owed = this.#about = 0;
      this.#suppressLifecycle = 0;
      child.on('data', (chunk, raw) => { if (child === this.#process) this.#receive(chunk, raw); });
      child.on('exit', () => { if (child === this.#process) this.#crashed(); });
    };
    this.#lazy = lazy;
    // Fork and confine a virgin uncommitted engine immediately so sandbox
    // setup overlaps target attachment, viewport config, and HTTP fetches,
    // while still deferring the initial about:blank commit until needed.
    this.#renew();
  }
  get isLazy() { return this.#lazy; }
  updateLazy(fn) { if (this.#lazyCommit) fn(this.#lazyCommit); }
  #materialize(flushBlank = true) {
    if (!this.#lazy) return;
    this.#lazy = false;
    if (!this.#process) this.#renew();
    if (flushBlank && this.#lazyCommit) {
      const pending = this.#lazyCommit;
      this.#lazyCommit = null;
      this.#commits.push({ last: this.#nextId, slot: 0 });
      this.#send(pending);
    } else {
      this.#lazyCommit = null;
    }
  }
  #crashed() {
    if (this.#exited) return;
    this.#end('Target crashed');
    for (const seat of this.#seats.values()) seat.onexit();
    if (!this.#released) this.onexit();
  }
  #end(why) {
    this.#exited = true;
    clearTimeout(this.#timer);
    clearTimeout(this.#watchdog);
    this.#timer = null;
    this.#watchdog = null;
    this.#lazy = false;
    this.#lazyCommit = null;
    this.#suppressLifecycle = 0;
    this.#process?.kill();
    for (const { reject } of this.#pending.values()) reject(new Error(why));
    this.#pending.clear();
  }

  // Events from a script can arrive before its synchronous CDP reply.
  // Wait for this command's idle marker, not later commands or promises
  // that may remain pending until the old document goes away.
  afterTurn(f) {
    if (this.#owed) (this.#onIdle ??= []).push(f);
    else setImmediate(f);
  }

  // Runs a CDP method in the page.
  call(method, params = {}, r = 0) {
    if (this.#exited) return Promise.reject(new Error('Target crashed'));
    if (this.isLazy) this.#materialize(true);
    const id = ++this.#nextId;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject, r });
      this.#send(r ? { t: 'cdp', id, place: r, method, params } : { t: 'cdp', id, method, params });
    });
  }
  // Runs a pause-safe inspection command while the engine is blocked in host_pause.
  // Does not increment #owed because host_pause replies without an idle marker.
  callWhilePaused(method, params = {}, r = 0) {
    if (this.#exited) return Promise.reject(new Error('Target crashed'));
    if (this.isLazy) this.#materialize(true);
    const id = ++this.#nextId;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject, r });
      this.#write(r ? { t: 'cdp', paused: true, id, place: r, method, params } : { t: 'cdp', paused: true, id, method, params });
    });
  }
  // `t` must stay the first key of every line: the engine looks for it there.
  commit(message) {
    if (this.#exited) return;
    if (this.isLazy) {
      if (!this.#lazyCommit && message.url === 'about:blank' && !message.html && !message.keep &&
          !message.opts?.opener && !message.scripts?.length && !message.worldScripts?.length) {
        this.#lazyCommit = { t: 'commit', ...message };
        const ctx = message.ctx;
        setImmediate(() => {
          if (this.#exited || !this.isLazy || this.#lazyCommit?.ctx !== ctx) return;
          // A listener can materialize the blank synchronously. Suppress only
          // the events already delivered when the engine starts reporting.
          this.#suppressLifecycle = 1;
          this.onevent({ lifecycle: 'DOMContentLoaded', ctx });
          if (this.#exited || !this.isLazy || this.#lazyCommit?.ctx !== ctx) return;
          this.#suppressLifecycle |= 2;
          this.onevent({ lifecycle: 'load', ctx });
        });
        return;
      }
      // First real navigation replaces the untouched blank document directly
      // without ever spawning and killing an initial about:blank process.
      this.#materialize(false);
    }
    this.#suppressLifecycle = 0;
    this.#commits.push({ last: this.#nextId, slot: 0 });
    this.#send({ t: 'commit', ...message });
  }
  // Every document has a process of its own: the next one gets its when this
  // one has seen to what it was sent.
  #turn() {
    if (!this.#after || this.#owed > 0 || this.#exited) return;
    const after = this.#after;
    this.#after = null;
    this.#renew();
    for (const message of after) this.#send(message);
  }
  // A document in a frame of the engine's page. `place` in a line says which.
  get hasScripts() { return !this.#exited && !this.#released; }
  get hasPopups() { return this.#popups.size > 0; }
  seat(place, popup = false) {
    if (this.isLazy) this.#materialize(true);
    if (popup) this.#popups.add(place);
    const seat = new Seat(this, place, message => {
      if (message.t === 'enter') this.#commits.push({ last: this.#nextId, slot: place });
      if (message.t === 'leave') { this.#drop(p => p.r === place, 'Cannot find context with specified id'); if (this.#seats.get(place) === seat) this.#seats.delete(place); }
      if (message.t === 'leave' && this.#popups.delete(place)) {
        if (this.#released && !this.hasPopups) {
          this.#end('Target closed');
          return;
        }
        if (seat.onlateclose) this.#moved.set(place, seat);
      }
      if (!this.#exited) this.#send(message);
    });
    this.#seats.set(place, seat);
    this.#moved.delete(place);
    return seat;
  }
  #drop(which, why) { for (const [id, p] of this.#pending) if (which(p, id)) { this.#pending.delete(id); p.reject(new Error(why)); } }
  fetched(id, r) {
    if (this.#exited) return;
    if (this.isLazy) {
      if (id === -1 && r && typeof r === 'object' && Object.keys(r).length === 1 && 'offline' in r) {
        this.updateLazy(c => { c.opts.offline = r.offline; });
        return;
      }
      this.#materialize(true);
    }
    this.#send({ t: 'fetched', id, r });
  }
  // A message for a script: {[name]: m}, whose bytes nobody reads on the way.
  message(name, { bytes, ...m }) {
    if (bytes instanceof Buffer) this.pass(`{${JSON.stringify(name)}:${JSON.stringify(m)},"raw":"bytes","buffer":true}`, bytes);
    else this.fetched(-1, { [name]: m });
  }
  // Like fetched(-1, ...) with an answer that is JSON already, and bytes for
  // the property that it names. There can be thousands of these.
  pass(json, bytes, place = '') {
    if (this.#exited) return;
    if (this.isLazy) this.#materialize(true);
    this.#send({ t: 'fetched', line: `{"t":"fetched",${place}"id":-1,"r":${json}}`, bytes });
  }
  answerDialog(accept, text) {
    this.#dialogOpen = false;
    this.#write(accept ? { t: 'dialog', accept: true, text: text ?? '' } : { t: 'dialog', accept: false });
    this.#guard();
  }
  kill() {
    // A popup can outlive its opener. Retire only the primary realm and
    // release the process when the last independent top-level seat leaves.
    if (!this.hasPopups || this.#exited) { this.#end('Cannot find context with specified id'); return; }
    this.#released = true;
    this.#drop(p => !p.r, 'Inspected target navigated or closed');
    this.onevent = () => {};
    this.#send({t:'leave',place:0});
  }

  #send(message) {
    if (this.#after || message.t === 'commit' && this.#used) { message.bytes?.keep?.(); (this.#after ??= []).push(message); this.#turn(); return; }
    this.#used = true;
    // When responses are queued behind an earlier turn, let the page
    // service a bounded group before sampling timers and rendering.
    if (this.#owed && message.t === 'fetched' && message.id > 0 &&
        (message.r.status !== undefined || message.r.error !== undefined)) message.burst = true;
    this.#owed++;
    if (this.#timer !== null) { clearTimeout(this.#timer); this.#timer = null; }
    this.#write(message);
    // Queuing more work cannot extend the current command's deadline.
    // Progress reports and dialog completion restart the clock.
    if (this.#owed === 1) this.#guard();
  }
  #write(message) {
    if (this.#exited) return;
    if (message.line) { this.#process.writeFetchedRaw(message.line, message.bytes); return; }
    if ((message.t === 'commit' || message.t === 'enter') && message._rawHtml) {
      const { html: _h, _rawHtml, ...crest } = message;
      if (this.#process.writeCommitHtmlRaw &&
          this.#process.writeCommitHtmlRaw(JSON.stringify(crest), _rawHtml.bytes, !!message.opts?.documentStream)) return;
      const dec = new TextDecoder('utf-8').decode(_rawHtml);
      this.#process.writeLine(JSON.stringify({ ...crest, html: dec }));
      return;
    }
    if (message.t === 'fetched' && message.r) {
      const r = message.r;
      if (r._bodyHandle && this.#process.writeFetchedCached) {
        const handle = r._bodyHandle;
        const body = r.body, drop = r._bodyDrop, fb = r._bodyFallback;
        const getBody = r._getBody, recache = r._recache, onEvict = r._onEvict, afterSend = r._afterSend;
        r.body = r._bodyHandle = r._bodyDrop = r._bodyFallback = r._getBody = r._recache = r._onEvict = r._afterSend = undefined;
        const env = { t: 'fetched', id: message.id };
        if (message.place !== undefined) env.place = message.place;
        if (message.burst) env.burst = true;
        env.r = r;
        let envJson;
        if (this.#process.writeFetchedCachedObj) {
          const rc = this.#process.writeFetchedCachedObj(handle, env);
          if (rc >= 0) { if (drop) drop.dropInitialRaw(); else if (afterSend) afterSend(); return; }
          if (rc === -9) {
            envJson = JSON.stringify(env);
            if (this.#process.writeFetchedCached(handle, envJson)) { if (drop) drop.dropInitialRaw(); else if (afterSend) afterSend(); return; }
          }
        } else {
          envJson = JSON.stringify(env);
          if (this.#process.writeFetchedCached(handle, envJson)) { if (drop) drop.dropInitialRaw(); else if (afterSend) afterSend(); return; }
        }
        if (fb) fb.r.bytes._textHandle = undefined;
        else if (onEvict) onEvict();
        const h2 = fb ? fb.net._recacheTextBody(fb) : (recache ? recache() : 0);
        if (h2 > 0) {
          if (this.#process.writeFetchedCachedObj && this.#process.writeFetchedCachedObj(h2, env) >= 0) { if (drop) drop.dropInitialRaw(); else if (afterSend) afterSend(); return; }
          if (this.#process.writeFetchedCached(h2, envJson ?? JSON.stringify(env))) { if (drop) drop.dropInitialRaw(); else if (afterSend) afterSend(); return; }
        }
        const mat = fb ? fb.net._getTextBody(fb) : (getBody ? getBody() : body);
        if (drop) drop.dropInitialRaw(); else if (afterSend) afterSend();
        r.body = mat;
        if (this.#process.writeJson) this.#process.writeJson(env);
        else this.#process.writeLine(JSON.stringify(env));
        return;
      }
      if (r.raw) {
        const bytes = r._rawBytes;
        r._rawBytes = undefined;
        if (bytes.length >= 256) { this.#process.writeFetchedRaw(JSON.stringify(message), bytes); return; }
        r[r.raw] = bytes.toString('latin1');
        r.raw = undefined;
      }
      if (message.id === -1 && r.documentStream !== undefined && r._rawBytes) {
        if (message.place === undefined && !message.burst &&
            this.#process.writeDocumentStreamRaw &&
            this.#process.writeDocumentStreamRaw(r.documentStream, r._rawBytes.bytes, !!r.end)) return;
        const text = new TextDecoder('utf-8').decode(r._rawBytes);
        if (message.place === undefined && !message.burst && text.length >= 256 &&
            this.#process.writeDocumentStream &&
            this.#process.writeDocumentStream(r.documentStream, text, !!r.end)) return;
        const { _rawBytes, ...rrest } = r;
        this.#process.writeLine(JSON.stringify({ ...message, r: { ...rrest, text } }));
        return;
      }
      if (message.id === -1 && r.documentStream !== undefined && typeof r.text === 'string' &&
          r.text.length >= 256 && message.place === undefined && !message.burst && this.#process.writeDocumentStream) {
        if (this.#process.writeDocumentStream(r.documentStream, r.text, !!r.end)) return;
      }
    } else if (message.t === 'cdp' && message.method === 'Runtime.evaluate' && message.params &&
               this.#process.writeCdpExprCached) {
      if (typeof message.params._ksExpr === 'number') {
        const h = message.params._ksExpr;
        const { _ksExpr, ...prest } = message.params;
        const env = { t: 'cdp', ...(message.paused ? { paused: true } : {}), id: message.id, ...(message.place !== undefined ? { place: message.place } : {}), method: message.method, params: prest };
        if (this.#process.writeCdpExprCached(h, JSON.stringify(env))) return;
        const raw = typeof Process !== 'undefined' && Process.readCachedExpr ? Process.readCachedExpr(h) : null;
        if (typeof raw === 'string') {
          this.#process.writeLine(JSON.stringify({ ...env, params: { ...prest, expression: raw } }));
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
          if (this.#process.writeCdpExprCached(h, JSON.stringify(env))) return;
          EXPR_HANDLES.delete(expr);
        }
      }
    }
    if (this.#process.writeJson) this.#process.writeJson(message);
    else this.#process.writeLine(JSON.stringify(message));
  }
  #guard() {
    if (this.#owed > 0 && !this.#dialogOpen && !this.#exited) {
      this.#deadline = Date.now() + STUCK_MS;
      if (this.#watchdog === null) {
        this.#watchdog = setTimeout(this.#onWatchdog, STUCK_MS);
        this.#watchdog?.unref?.();
      }
    }
  }

  #receive(chunk, raw) {
    if (raw !== undefined) { this.#rawLine(chunk, raw); return; }
    if (typeof chunk === 'string') {
      if (chunk === '{"idle":-1}') { this.#line(IDLE_NEG1); return; }
      if (chunk === '{"idle":0}') { this.#line(IDLE_0); return; }
      if (chunk === '{"committed":true}') { this.#line(COMMITTED_TRUE); return; }
      this.#line(JSON.parse(chunk));
      return;
    }
    // The native driver already parsed the engine's JSON object or special reply.
    if (chunk && typeof chunk.subarray !== 'function') { this.#line(chunk); return; }
    let from = 0;
    for (;;) {
      if (this.#head !== null) {
        const part = chunk.subarray(from, from + this.#missing);
        this.#tail.push(part);
        from += part.length;
        this.#missing -= part.length;
        if (this.#missing) return;
        const head = this.#head, bytes = this.#tail.length === 1 ? part : Buffer.concat(this.#tail);
        this.#head = null;
        this.#tail = [];
        try { this.#rawLine(head, bytes); } catch (error) { console.error('Uncaught', error?.stack ?? error); }
        continue;
      }
      const at = chunk.indexOf(10, from);
      if (at < 0) break;
      this.#tail.push(chunk.subarray(from, at));
      const line = this.#tail.length === 1 ? this.#tail[0] : Buffer.concat(this.#tail);
      this.#tail = [];
      this.#tailSize = 0;
      from = at + 1;
      if (tooHeavy(line)) { this.#crashed(); return; }
      if (line[0] === 35) { // "#B <length> <line>", then as many bytes
        const length = /^#B (\d{1,10}) /.exec(line.toString('latin1', 0, 16));
        if (!length || line.length + 1 + +length[1] > RAW_MAX) { this.#crashed(); return; }
        this.#head = line.toString('utf8', length[0].length);
        this.#missing = +length[1];
        continue;
      }
      // A bad line must not take those after it along.
      if (line.length) try { this.#line(JSON.parse(line.toString())); } catch (error) { console.error('Uncaught', error?.stack ?? error); }
    }
    if (from < chunk.length) {
      this.#tail.push(chunk.subarray(from));
      this.#tailSize += chunk.length - from;
      if (this.#tailSize > LINE_MAX) this.#crashed();
    }
  }
  // Only what may carry bytes gets them. Any other line isn't from our engine.
  #rawLine(head, bytes) {
    let m = null;
    try { m = JSON.parse(head); } catch {}
    const name = RAW_POSTS.get(m?.post);
    if (!name || !m.data || typeof m.data !== 'object') { this.#crashed(); return; }
    // An upload can take longer than this event.
    if (m.post === 'fetch' || m.post === 'socketSend') bytes.keep?.();
    m.data[name] = bytes;
    this.#line(m);
  }
  #scheduleTick(ms) {
    this.#timer = setTimeout(() => this.#send({ t: 'tick' }), Math.min(ms, 2 ** 31 - 1));
  }
  #onCommitted() {
    // Even a detached frame consumes its own queue entry. Otherwise the
    // next navigation would cancel calls in the wrong document.
    const { last, slot } = this.#commits.shift() ?? { last: 0, slot: 0 };
    this.#drop((p, id) => id <= last && (!slot || (p.r === slot)), 'Inspected target navigated or closed');
  }
  #line(m) {
    if (this.#exited) return;
    if (m.idle !== undefined) {
      this.#owed--;
      if (this.#onIdle) {
        for (const f of this.#onIdle) setImmediate(f);
        this.#onIdle = null;
      }
      this.#guard();
      if (this.#timer !== null) { clearTimeout(this.#timer); this.#timer = null; }
      if (this.#after) { this.#turn(); return; }
      if (m.idle >= 0 && this.#owed <= 0) {
        // A message backlog is runnable now. The asynchronous round trip
        // through the page process already yields to the rest of the host.
        if (m.idle === 0) this.#send({ t: 'tick' });
        else this.#scheduleTick(m.idle);
      }
      return;
    }
    // Associate the small raster report with its request. The native driver
    // can still forward a large image without reading its base64 into JS.
    if (m.raster !== undefined) {
      const p = this.#pending.get(m.raster);
      if (p) p.raster = m;
      return;
    }
    if (m.id !== undefined) {
      const p = this.#pending.get(m.id);
      if (!p) return;
      this.#pending.delete(m.id);
      if (m.error) p.reject(Object.assign(new Error(m.error.message), { code: m.error.code }));
      else {
        if (p.raster) Object.defineProperty(m.result, 'raster', {value:p.raster});
        p.resolve(m.result);
      }
      return;
    }
    if (m.realm !== undefined) { this.#about = m.realm; return; }
    if (m.committed !== undefined) {
      this.#onCommitted();
      return;
    }
    // A replacement document is already installed in the host while the
    // old process finishes its pending commands. Drain replies above, but
    // never attach old frame requests or lifecycle events to the new page.
    const target = this.#about ? this.#seats.get(this.#about) : this;
    if (this.#after || !target) {
      // Synchronous host calls still need an answer before the old process
      // can reach idle, even when their frame has already been detached.
      if (m.dialog) this.answerDialog(false, m.dialog === 'sync' ? '{}' : '');
      // A window can be closed just before the script that does so hears
      // that it has moved to another process.
      else if (!this.#after && m.post === 'close') this.#moved.get(this.#about)?.onlateclose?.();
      return;
    }
    if (this.#suppressLifecycle && !this.#about && m.lifecycle) {
      if (m.lifecycle === 'DOMContentLoaded' && (this.#suppressLifecycle & 1)) {
        this.#suppressLifecycle &= ~1;
        return;
      }
      if (m.lifecycle === 'load' && (this.#suppressLifecycle & 2)) {
        this.#suppressLifecycle &= ~2;
        return;
      }
    }
    if (m.dialog) { this.#dialogOpen = true; this.#guard(); }
    target.onevent(m);
  }
}

// A document that shares the engine of the document its frame is in.
class Seat {
  get owner() { return this.#engine; }
  #engine;
  #place;
  #send;
  onevent = () => {};
  onlateclose = null; // for a popup, while it has a window
  onexit = () => {};
  constructor(engine, place, send) { this.#engine = engine; this.#place = place; this.#send = send; }
  call(method, params) { return this.#engine.call(method, params, this.#place); }
  callWhilePaused(method, params) { return this.#engine.callWhilePaused(method, params, this.#place); }
  commit(message) { this.#send({ t: 'enter', place: this.#place, ...message }); }
  fetched(id, r) { this.#send({ t: 'fetched', place: this.#place, id, r }); }
  message = Engine.prototype.message;
  pass(json, bytes) { this.#engine.pass(json, bytes, `"place":${this.#place},`); }
  answerDialog(accept, text) { this.#engine.answerDialog(accept, text); }
  seat(place) { return this.#engine.seat(place); }
  kill() { this.#send({ t: 'leave', place: this.#place }); }
}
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
