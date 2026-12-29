// Web Audio: the graph, parameter automation and offline rendering. There is
// no audio device, so a realtime context keeps only a clock; an offline
// context computes every sample, one render quantum at a time.
(() => {
  const AUDIO = $.symbol('web audio'), TOKEN = {};
  const F32 = Float32Array, F64 = Float64Array, I16 = Int16Array, I32 = Int32Array, DV = DataView, U8 = Uint8Array, dateNow = G.Date.now;
  const Q = 128, MAXF = 3.4028234663852886e38;
  const slot = (o, kind) => {
    const s = o === null || typeof o !== 'object' || !hasOwn(o, AUDIO) ? undefined : o[AUDIO];
    if (!s || (kind && !s.kinds.includes(kind))) throw new TypeError('Illegal invocation');
    return s;
  };
  const mark = (o, s, ...kinds) => { s.kinds = kinds; s.owner = o; hide(o, AUDIO, s); return s; };
  const float = v => {
    const n = Math.fround(+v);
    if (!Number.isFinite(n)) throw new TypeError('The provided float value is non-finite.');
    return n;
  };
  const double = v => {
    const n = +v;
    if (!Number.isFinite(n)) throw new TypeError('The provided double value is non-finite.');
    return n;
  };
  const time = v => {
    const n = double(v);
    if (n < 0) throw new RangeError('The time provided is negative.');
    return n;
  };
  const dict = v => {
    if (v === undefined || v === null) return {};
    if (typeof v !== 'object' && typeof v !== 'function') throw new TypeError('The options provided are not an object.');
    return v;
  };
  const oneOf = (v, values, what) => {
    const s = str(v);
    if (!values.includes(s)) throw new TypeError(`The provided value '${s}' is not a valid enum value of type ${what}.`);
    return s;
  };
  const getter = (C, map) => getters(C.prototype, map);
  const task = f => queueTask(f);
  const emit = (target, type) => task(() => fire(target, new Event(type)));

  // ------------------------------------------------------------- AudioBuffer
  const checkShape = (channels, length, rate) => {
    if (!(channels >= 1 && channels <= 32)) fail('NotSupportedError', `The number of channels provided (${channels}) is outside the range [1, 32].`);
    if (!(length >= 1)) fail('NotSupportedError', `The number of frames provided (${length}) is less than the minimum bound (1).`);
    if (!(rate >= 3000 && rate <= 768000)) fail('NotSupportedError', `The sample rate provided (${rate}) is outside the range [3000, 768000].`);
  };
  class AudioBuffer {
    constructor(options) {
      need(1, arguments, "'AudioBuffer'");
      const o = dict(options);
      if (o.length === undefined || o.sampleRate === undefined) throw new TypeError("Failed to construct 'AudioBuffer': length and sampleRate are required.");
      const length = toULong(o.length), channels = o.numberOfChannels === undefined ? 1 : toULong(o.numberOfChannels), rate = float(o.sampleRate);
      checkShape(channels, length, rate);
      const data = [];
      for (let i = 0; i < channels; i++) data[i] = new F32(length);
      mark(this, { data, length, rate }, 'buffer');
    }
    getChannelData(channel) {
      const s = slot(this, 'buffer');
      need(1, arguments, "'getChannelData' on 'AudioBuffer'");
      const c = toULong(channel);
      if (c >= s.data.length) fail('IndexSizeError', 'channel index is out of range.');
      return s.data[c];
    }
    copyFromChannel(destination, channelNumber, bufferOffset = 0) {
      const s = slot(this, 'buffer');
      need(2, arguments, "'copyFromChannel' on 'AudioBuffer'");
      copyChannel(s, destination, channelNumber, bufferOffset, false);
    }
    copyToChannel(source, channelNumber, bufferOffset = 0) {
      const s = slot(this, 'buffer');
      need(2, arguments, "'copyToChannel' on 'AudioBuffer'");
      copyChannel(s, source, channelNumber, bufferOffset, true);
    }
  }
  const copyChannel = (s, view, channelNumber, bufferOffset, into) => {
    if ($.typedInfo(view, 0) < 0 || view[Symbol.toStringTag] !== 'Float32Array') throw new TypeError('The array is not a Float32Array.');
    const c = toULong(channelNumber), at = toULong(bufferOffset);
    if (c >= s.data.length) fail('IndexSizeError', 'The channelNumber provided is out of range.');
    const data = s.data[c], n = Math.max(0, Math.min(view.length, data.length - at));
    if (into) for (let i = 0; i < n; i++) data[at + i] = view[i];
    else for (let i = 0; i < n; i++) view[i] = data[at + i];
  };
  getter(AudioBuffer, {
    sampleRate() { return slot(this, 'buffer').rate; },
    length() { return slot(this, 'buffer').length; },
    duration() { const s = slot(this, 'buffer'); return s.length / s.rate; },
    numberOfChannels() { return slot(this, 'buffer').data.length; },
  });
  Object.defineProperty(AudioBuffer, 'length', { value: 1, configurable: true });
  tag(AudioBuffer, 'AudioBuffer');
  const makeBuffer = (channels, length, sampleRate) => new AudioBuffer({ numberOfChannels: channels, length, sampleRate });

  // -------------------------------------------------------------- AudioParam
  // Events are kept in time order. `from` is the value in force when an event
  // begins, which ramps interpolate from and target curves decay from.
  const endOf = e => (e.type === 'curve' ? [e.time + e.duration, e.curve[e.curve.length - 1]] : [e.time, e.type === 'target' ? e.from : e.value]);
  const during = (e, t) => {
    if (e.type === 'target') return e.tau === 0 ? e.value : e.value + (e.from - e.value) * Math.exp(-(t - e.time) / e.tau);
    if (e.type === 'curve') {
      const n = e.curve.length;
      if (t >= e.time + e.duration) return e.curve[n - 1];
      const x = (t - e.time) * (n - 1) / e.duration, k = Math.floor(x);
      return e.curve[k] + (e.curve[k + 1] - e.curve[k]) * (x - k);
    }
    return e.value;
  };
  const isRamp = e => e.type === 'linear' || e.type === 'exponential';
  const settle = p => {
    let prev = null;
    for (const e of p.events) {
      if (!prev) e.from = e.base;
      else if (prev.type === 'target') e.from = during(prev, e.time);
      else e.from = endOf(prev)[1];
      prev = e;
    }
  };
  const valueAt = (p, t) => {
    const ev = p.events;
    let lo = 0, hi = ev.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (ev[m].time <= t + 1e-9) lo = m + 1; else hi = m; }
    const prev = ev[lo - 1], next = ev[lo];
    if (next && isRamp(next)) {
      const [t0, v0] = !prev ? [next.baseTime, next.base] : prev.type === 'target' ? [prev.time, prev.from] : endOf(prev);
      if (!(prev && prev.type === 'curve' && t < t0)) {
        const span = next.time - t0, x = span > 0 ? Math.max(0, (t - t0) / span) : 1;
        if (next.type === 'linear') return v0 + (next.value - v0) * x;
        return v0 * next.value > 0 ? v0 * Math.pow(next.value / v0, x) : v0;
      }
    }
    return prev ? during(prev, t) : p.value;
  };
  const clamp = (p, v) => (v < p.min ? p.min : v > p.max ? p.max : v);
  const insert = (p, e) => {
    const ev = p.events;
    for (const o of ev) {
      const inCurve = o.type === 'curve' && e.time > o.time && e.time < o.time + o.duration;
      const overlaps = e.type === 'curve' && o.time > e.time && o.time < e.time + e.duration;
      if (inCurve || overlaps) fail('NotSupportedError', 'The automation event overlaps a value curve.');
    }
    e.base = p.current;
    e.baseTime = p.context.frame / p.context.rate;
    let i = ev.length;
    while (i > 0 && ev[i - 1].time > e.time) i--;
    if (i > 0 && ev[i - 1].time === e.time && ev[i - 1].type === e.type) ev[i - 1] = e;
    else ev.splice(i, 0, e);
    settle(p);
  };
  const setNow = (p, n) => {
    insert(p, { type: 'set', time: p.context.frame / p.context.rate, value: n });
    p.current = clamp(p, n);
    p.value = n;
    p.setAt = p.context.frame;
  };
  class AudioParam {
    constructor(token) { if (token !== TOKEN) illegal(); }
    get value() {
      const p = slot(this, 'param'), c = p.context;
      if (p.events.length && c.frame > 0 && p.setAt !== c.frame) return Math.fround(clamp(p, valueAt(p, (c.frame - Q) / c.rate)));
      return p.current;
    }
    set value(v) { setNow(slot(this, 'param'), float(v)); }
    get automationRate() { return slot(this, 'param').automationRate; }
    set automationRate(v) {
      const p = slot(this, 'param'), s = str(v);
      if (s !== 'a-rate' && s !== 'k-rate') return;
      if (p.fixedRate) fail('InvalidStateError', 'The automation rate of this AudioParam cannot be changed.');
      p.automationRate = s;
    }
    get defaultValue() { return slot(this, 'param').defaultValue; }
    get minValue() { return slot(this, 'param').min; }
    get maxValue() { return slot(this, 'param').max; }
    setValueAtTime(value, startTime) {
      const p = slot(this, 'param');
      need(2, arguments, "'setValueAtTime' on 'AudioParam'");
      insert(p, { type: 'set', value: float(value), time: time(startTime) });
      return this;
    }
    linearRampToValueAtTime(value, endTime) {
      const p = slot(this, 'param');
      need(2, arguments, "'linearRampToValueAtTime' on 'AudioParam'");
      insert(p, { type: 'linear', value: float(value), time: time(endTime) });
      return this;
    }
    exponentialRampToValueAtTime(value, endTime) {
      const p = slot(this, 'param');
      need(2, arguments, "'exponentialRampToValueAtTime' on 'AudioParam'");
      const v = float(value), t = time(endTime);
      if (v === 0) throw new RangeError('The target value of an exponential ramp cannot be zero.');
      insert(p, { type: 'exponential', value: v, time: t });
      return this;
    }
    setTargetAtTime(target, startTime, timeConstant) {
      const p = slot(this, 'param');
      need(3, arguments, "'setTargetAtTime' on 'AudioParam'");
      const v = float(target), t = time(startTime), tau = float(timeConstant);
      if (tau < 0) throw new RangeError('The time constant cannot be negative.');
      insert(p, { type: 'target', value: v, time: t, tau });
      return this;
    }
    setValueCurveAtTime(values, startTime, duration) {
      const p = slot(this, 'param');
      need(3, arguments, "'setValueCurveAtTime' on 'AudioParam'");
      const curve = Array.from(values, float), t = time(startTime), d = double(duration);
      if (d <= 0) throw new RangeError('The duration must be positive.');
      if (curve.length < 2) fail('InvalidStateError', 'The curve needs at least two values.');
      insert(p, { type: 'curve', curve, time: t, duration: d });
      return this;
    }
    cancelScheduledValues(cancelTime) {
      const p = slot(this, 'param');
      need(1, arguments, "'cancelScheduledValues' on 'AudioParam'");
      const t = time(cancelTime);
      p.events = p.events.filter(e => e.time < t && !(e.type === 'curve' && e.time + e.duration > t));
      return this;
    }
    cancelAndHoldAtTime(cancelTime) {
      const p = slot(this, 'param');
      need(1, arguments, "'cancelAndHoldAtTime' on 'AudioParam'");
      const t = time(cancelTime);
      if (!p.events.length) return this;
      const held = valueAt(p, t), next = p.events.find(e => e.time > t);
      p.events = p.events.filter(e => e.time <= t && !(e.type === 'curve' && e.time + e.duration > t));
      insert(p, { type: next && isRamp(next) ? next.type : 'set', value: held, time: t });
      return this;
    }
  }
  tag(AudioParam, 'AudioParam');
  const makeParam = (node, defaultValue, min = -MAXF, max = MAXF, automationRate = 'a-rate', fixedRate = false) => {
    const o = new AudioParam(TOKEN);
    const p = mark(o, { context: node.context, defaultValue: Math.fround(defaultValue), value: Math.fround(defaultValue),
      current: Math.fround(defaultValue), min, max, automationRate, fixedRate, events: [], inputs: [], setAt: -1 }, 'param');
    node.params.push(p);
    return p;
  };
  const paramGetters = (C, kind, names) => { for (const k of names) getter(C, { [k]() { return slot(this, kind)[k].owner; } }); };
  const initParam = (p, v) => { if (v !== undefined) { p.value = float(v); p.current = clamp(p, p.value); } };

  // ------------------------------------------------------------------ mixing
  // Adds one signal into another, up- or down-mixing by speaker layout.
  const add = (out, at, src, from, k, n) => {
    const a = out[at], b = src[from];
    for (let i = 0; i < n; i++) a[i] += b[i] * k;
  };
  const mixInto = (out, src, interpretation, n) => {
    const from = src.length, to = out.length, h = Math.sqrt(0.5);
    const speakers = interpretation === 'speakers' && [1, 2, 4, 6].includes(from) && [1, 2, 4, 6].includes(to) && from !== to;
    if (!speakers) { for (let c = 0; c < Math.min(from, to); c++) add(out, c, src, c, 1, n); return; }
    const put = (at, ...terms) => { for (let i = 0; i < terms.length; i += 2) add(out, at, src, terms[i], terms[i + 1], n); };
    if (from === 1) {
      if (to === 6) put(2, 0, 1);
      else { put(0, 0, 1); put(1, 0, 1); }
    } else if (to === 1) {
      if (from === 2) put(0, 0, .5, 1, .5);
      else if (from === 4) put(0, 0, .25, 1, .25, 2, .25, 3, .25);
      else put(0, 0, h, 1, h, 2, 1, 4, .5, 5, .5);
    } else if (from === 2) { put(0, 0, 1); put(1, 1, 1); }
    else if (to === 2) {
      if (from === 4) { put(0, 0, .5, 2, .5); put(1, 1, .5, 3, .5); }
      else { put(0, 0, 1, 2, h, 4, h); put(1, 1, 1, 2, h, 5, h); }
    } else if (from === 4) { put(0, 0, 1); put(1, 1, 1); put(4, 2, 1); put(5, 3, 1); }
    else { put(0, 0, 1, 2, h); put(1, 1, 1, 2, h); put(2, 4, 1); put(3, 5, 1); }
  };
  const silence = count => { const out = []; for (let i = 0; i < count; i++) out[i] = new F32(Q); return out; };
  // The summed signal of one of a node's inputs, or null when everything
  // feeding it is silent. The caller may write to it.
  const inputOf = (node, frame, n, input = 0) => {
    const signals = [];
    for (const c of node.inputs) if (c.input === input) { const s = pull(c.from, frame, n, c.output); if (s) signals.push(s); }
    const mode = node.channelCountMode;
    if (!signals.length) return null;
    let count = node.channelCount;
    if (mode !== 'explicit') {
      let widest = 1;
      for (const s of signals) widest = Math.max(widest, s.length);
      count = mode === 'max' ? widest : Math.min(widest, count);
    }
    const out = silence(count);
    for (const s of signals) mixInto(out, s, node.channelInterpretation, n);
    return out;
  };
  // One output of a node for the quantum at `frame`. Only a splitter has
  // several, and gives a list of them.
  const pull = (node, frame, n, output = 0) => {
    if (node.stamp !== frame) {
      if (node.busy) return null;
      node.busy = true;
      const out = node.process(node, frame, n);
      node.busy = false;
      node.stamp = frame;
      node.output = node.muted ? null : out;
    }
    return node.splits && node.output ? node.output[output] : node.output;
  };
  // The nodes that feed themselves, among those that render. A split delay
  // does not pass its input on within a quantum, so it breaks a cycle.
  const cycles = (c, seen, whole) => {
    const found = new Set(), open = new Set(), stack = [];
    const visit = node => {
      const at = seen.size;
      let low = at, own = false;
      seen.set(node, at);
      open.add(node);
      stack.push(node);
      const follow = from => {
        if (from === node) own = true;
        if (!seen.has(from)) low = Math.min(low, visit(from));
        else if (open.has(from)) low = Math.min(low, seen.get(from));
      };
      if (whole || !node.split) for (const e of node.inputs) follow(e.from);
      for (const p of node.params) for (const e of p.inputs) follow(e.from);
      if (low === at) {
        const group = stack.splice(stack.indexOf(node));
        for (const g of group) { open.delete(g); if (own || group.length > 1) found.add(g); }
      }
      return low;
    };
    for (const node of [c.destination, ...c.live]) if (!seen.has(node)) visit(node);
    return found;
  };
  // The standard splits each delay in a cycle in two, and mutes every cycle
  // that is left.
  const arrange = c => {
    const seen = new Map();
    const cyclic = cycles(c, seen, true);
    for (const node of seen.keys()) node.split = cyclic.has(node) && node.kinds.includes('delay');
    seen.clear();
    const muted = cycles(c, seen, false);
    for (const node of seen.keys()) node.muted = muted.has(node);
    c.changed = false;
  };
  // The one value a parameter has from `frame` on, if nothing can change it.
  const steady = (p, frame) => {
    if (p.inputs.length) return undefined;
    const t = frame / p.context.rate, e = p.events[p.events.length - 1];
    let v = p.value;
    if (e) {
      if (p.automationRate !== 'k-rate' && (e.type === 'target' || endOf(e)[0] > t)) return undefined;
      v = valueAt(p, t);
    }
    return Math.fround(clamp(p, v));
  };
  const paramValues = (p, frame, n) => {
    const out = new F32(Q), rate = p.context.rate, fixed = steady(p, frame);
    if (fixed !== undefined) return out.fill(fixed);
    if (p.events.length) {
      if (p.automationRate === 'k-rate') out.fill(valueAt(p, frame / rate));
      else for (let i = 0; i < n; i++) out[i] = valueAt(p, (frame + i) / rate);
    } else out.fill(p.value);
    const signals = [];
    for (const c of p.inputs) { const s = pull(c.from, frame, n, c.output); if (s) signals.push(s); }
    if (signals.length) {
      const mono = silence(1);
      for (const s of signals) mixInto(mono, s, 'speakers', n);
      for (let i = 0; i < n; i++) out[i] += mono[0][i];
      if (p.automationRate === 'k-rate') out.fill(out[0]);
    }
    for (let i = 0; i < n; i++) { const v = out[i]; if (v !== v) out[i] = p.defaultValue; else if (v < p.min || v > p.max) out[i] = clamp(p, v); }
    return out;
  };

  // The same as one number when it holds for the whole quantum. `valueOf`
  // reads either form.
  const paramSpan = (p, frame, n) => {
    const fixed = steady(p, frame);
    if (fixed !== undefined) return fixed;
    const out = paramValues(p, frame, n);
    return p.automationRate === 'k-rate' ? out[0] : out;
  };
  const valueOf = (v, i) => (typeof v === 'number' ? v : v[i]);

  // --------------------------------------------------------------- AudioNode
  const MODES = ['max', 'clamped-max', 'explicit'], INTERPRETATIONS = ['speakers', 'discrete'];
  const setChannelCount = (s, v) => {
    const n = toULong(v);
    if (s.fixedCount && n !== s.channelCount) fail('InvalidStateError', `The channel count of this node cannot be changed from ${s.channelCount}.`);
    if (s.stereo && !(n >= 1 && n <= 2)) fail('NotSupportedError', `The channel count provided (${n}) is outside the range [1, 2].`);
    if (!(n >= 1 && n <= 32)) fail('NotSupportedError', `The channel count provided (${n}) is outside the range [1, 32].`);
    if (s.destination) {
      if (s.context.offline) { if (n !== s.channelCount) fail('InvalidStateError', 'The channel count of an offline destination cannot be changed.'); }
      else if (n > s.maxChannelCount) fail('IndexSizeError', 'The channel count exceeds maxChannelCount.');
    }
    s.channelCount = n;
  };
  const setMode = (s, v) => {
    const mode = str(v);
    if (!MODES.includes(mode)) return;
    if (s.destination && s.context.offline && mode !== s.channelCountMode) fail('InvalidStateError', 'The channel count mode of an offline destination cannot be changed.');
    if (s.fixedCount && mode !== s.channelCountMode) fail('InvalidStateError', 'The channel count mode of this node cannot be changed.');
    if (s.stereo && mode === 'max') fail('NotSupportedError', "The channel count mode of this node cannot be 'max'.");
    s.channelCountMode = mode;
  };
  const setInterpretation = (s, v) => {
    const i = str(v);
    if (!INTERPRETATIONS.includes(i)) return;
    if (s.splits && i !== s.channelInterpretation) fail('InvalidStateError', 'The channel interpretation of a splitter cannot be changed.');
    s.channelInterpretation = i;
  };
  class AudioNode extends EventTarget {
    constructor(token) { if (token !== TOKEN) illegal(); super(); }
    get context() { return slot(this, 'node').context.owner; }
    get numberOfInputs() { return slot(this, 'node').numberOfInputs; }
    get numberOfOutputs() { return slot(this, 'node').numberOfOutputs; }
    get channelCount() { return slot(this, 'node').channelCount; }
    set channelCount(v) { setChannelCount(slot(this, 'node'), v); }
    get channelCountMode() { return slot(this, 'node').channelCountMode; }
    set channelCountMode(v) { setMode(slot(this, 'node'), v); }
    get channelInterpretation() { return slot(this, 'node').channelInterpretation; }
    set channelInterpretation(v) { setInterpretation(slot(this, 'node'), v); }
    connect(destination, output = 0, input = 0) {
      const s = slot(this, 'node');
      need(1, arguments, "'connect' on 'AudioNode'");
      const d = slot(destination);
      if (!d.kinds.includes('node') && !d.kinds.includes('param')) throw new TypeError("Failed to execute 'connect' on 'AudioNode': parameter 1 is not of type 'AudioNode'.");
      const param = d.kinds.includes('param');
      if (d.context !== s.context) fail('InvalidAccessError', 'cannot connect to a destination belonging to a different audio context.');
      const from = toULong(output), to = param ? 0 : toULong(input);
      if (from >= s.numberOfOutputs) fail('IndexSizeError', 'output index exceeds number of outputs.');
      if (!param && to >= d.numberOfInputs) fail('IndexSizeError', 'input index exceeds number of inputs.');
      if (!s.outputs.some(c => c.to === d && c.output === from && c.input === to)) {
        const c = { from: s, output: from, to: d, input: to };
        s.outputs.push(c);
        d.inputs.push(c);
        s.context.changed = true;
      }
      return param ? undefined : destination;
    }
    disconnect(destinationOrOutput) {
      const s = slot(this, 'node');
      const unlink = links => {
        for (const c of links) { c.to.inputs.splice(c.to.inputs.indexOf(c), 1); s.outputs.splice(s.outputs.indexOf(c), 1); }
        s.context.changed = true;
      };
      const outputArg = v => { const n = toULong(v); if (n >= s.numberOfOutputs) fail('IndexSizeError', 'The output index provided is out of range.'); return n; };
      if (arguments.length === 0) { unlink(s.outputs.slice()); return; }
      if (typeof destinationOrOutput !== 'object' && typeof destinationOrOutput !== 'function') {
        const output = outputArg(destinationOrOutput);
        unlink(s.outputs.filter(c => c.output === output));
        return;
      }
      const d = slot(destinationOrOutput);
      if (!d.kinds.includes('node') && !d.kinds.includes('param')) throw new TypeError("Failed to execute 'disconnect' on 'AudioNode': parameter 1 is not of type 'AudioNode'.");
      let links = s.outputs.filter(c => c.to === d);
      if (arguments.length > 1) { const output = outputArg(arguments[1]); links = links.filter(c => c.output === output); }
      if (arguments.length > 2 && d.kinds.includes('node')) {
        const input = toULong(arguments[2]);
        if (input >= d.numberOfInputs) fail('IndexSizeError', 'The input index provided is out of range.');
        links = links.filter(c => c.input === input);
      }
      if (!links.length) fail('InvalidAccessError', 'the given destination is not connected.');
      unlink(links);
    }
  }
  tag(AudioNode, 'AudioNode');
  const initNode = (node, context, options, fields, ...kinds) => {
    const s = mark(node, { context, inputs: [], outputs: [], params: [], numberOfInputs: 1, numberOfOutputs: 1, channelCount: 2,
      channelCountMode: 'max', channelInterpretation: 'speakers', stamp: -1, output: null, busy: false, split: false, muted: false, ...fields }, 'node', ...kinds);
    if (options.channelCount !== undefined) setChannelCount(s, options.channelCount);
    if (options.channelCountMode !== undefined) setMode(s, oneOf(options.channelCountMode, MODES, 'ChannelCountMode'));
    if (options.channelInterpretation !== undefined) setInterpretation(s, oneOf(options.channelInterpretation, INTERPRETATIONS, 'ChannelInterpretation'));
    return s;
  };
  const contextArg = (args, context, name) => {
    need(1, args, `'${name}'`);
    return slot(context, 'context');
  };
  class AudioDestinationNode extends AudioNode {
    constructor(token) { if (token !== TOKEN) illegal(); super(TOKEN); }
    get maxChannelCount() { return slot(this, 'destination').maxChannelCount; }
  }
  tag(AudioDestinationNode, 'AudioDestinationNode');

  class GainNode extends AudioNode {
    constructor(context, options) {
      const c = contextArg(arguments, context, 'GainNode'), o = dict(options);
      super(TOKEN);
      const s = initNode(this, c, o, { process: (node, frame, n) => {
        const input = inputOf(node, frame, n), gain = paramValues(node.gain, frame, n);
        if (!input) return null;
        for (const channel of input) for (let i = 0; i < n; i++) channel[i] *= gain[i];
        return input;
      } }, 'gain');
      s.gain = makeParam(s, 1);
      initParam(s.gain, o.gain);
    }
    get gain() { return slot(this, 'gain').gain.owner; }
  }
  Object.defineProperty(GainNode, 'length', { value: 1, configurable: true });
  tag(GainNode, 'GainNode');

  const finish = (C, name) => { Object.defineProperty(C, 'length', { value: 1, configurable: true }); tag(C, name); };
  const ports = (v, what) => {
    const n = v === undefined ? 6 : toULong(v);
    if (!(n >= 1 && n <= 32)) fail('IndexSizeError', `The number of ${what} provided (${n}) is outside the range [1, 32].`);
    return n;
  };
  class ChannelMergerNode extends AudioNode {
    constructor(context, options) {
      const c = contextArg(arguments, context, 'ChannelMergerNode'), o = dict(options), count = ports(o.numberOfInputs, 'inputs');
      super(TOKEN);
      initNode(this, c, o, { numberOfInputs: count, channelCount: 1, channelCountMode: 'explicit', fixedCount: true, process: (node, frame, n) => {
        let out = null;
        for (let i = 0; i < count; i++) {
          const input = inputOf(node, frame, n, i);
          if (input) { out = out || silence(count); out[i] = input[0]; }
        }
        return out;
      } }, 'merger');
    }
  }
  finish(ChannelMergerNode, 'ChannelMergerNode');
  class ChannelSplitterNode extends AudioNode {
    constructor(context, options) {
      const c = contextArg(arguments, context, 'ChannelSplitterNode'), o = dict(options), count = ports(o.numberOfOutputs, 'outputs');
      super(TOKEN);
      initNode(this, c, o, { numberOfOutputs: count, splits: true, channelCount: count, channelCountMode: 'explicit', fixedCount: true,
        channelInterpretation: 'discrete', process: (node, frame, n) => {
          const input = inputOf(node, frame, n);
          return input && input.map(channel => [channel]);
        } }, 'splitter');
    }
  }
  finish(ChannelSplitterNode, 'ChannelSplitterNode');

  // ------------------------------------------------------------------- delay
  // A delay keeps its past input as one signal per quantum, silent ones left out.
  const writeDelay = (s, frame, n) => {
    const q = frame / Q, signal = inputOf(s, frame, n);
    s.past[q % s.past.length] = signal && { q, signal };
  };
  const playDelay = (s, frame, n) => {
    if (s.split) s.context.writes.push(s);
    else writeDelay(s, frame, n);
    const time = paramSpan(s.delayTime, frame, n), rate = s.context.rate, least = s.split ? Q : 0;
    // Where each frame reads, in single precision so that a delay given in
    // whole frames stays whole.
    const at = new Float64Array(n);
    let low = Infinity, high = -Infinity;
    for (let i = 0; i < n; i++) {
      const p = frame + i - Math.max(least, Math.fround(valueOf(time, i) * rate));
      at[i] = p;
      if (p < low) low = p;
      if (p > high) high = p;
    }
    const first = Math.floor(low / Q), last = Math.floor(Math.ceil(high) / Q), blocks = [];
    let count = 0;
    for (let q = first; q <= last; q++) {
      const b = q < 0 ? null : s.past[q % s.past.length];
      blocks.push(b && b.q === q ? b.signal : null);
      if (blocks[q - first]) count = Math.max(count, b.signal.length);
    }
    if (!count) return null;
    for (let k = 0; k < blocks.length; k++) {
      const signal = blocks[k];
      if (signal && signal.length === count) continue;
      blocks[k] = silence(count);
      if (signal) mixInto(blocks[k], signal, s.channelInterpretation, Q);
    }
    const out = silence(count), start = first * Q;
    for (let c = 0; c < count; c++) {
      const to = out[c];
      for (let i = 0; i < n; i++) {
        const p = at[i] - start, k = Math.floor(p), x = p - k, a = blocks[k >> 7][c][k & 127];
        to[i] = x ? a + (blocks[(k + 1) >> 7][c][(k + 1) & 127] - a) * x : a;
      }
    }
    return out;
  };
  class DelayNode extends AudioNode {
    constructor(context, options) {
      const c = contextArg(arguments, context, 'DelayNode'), o = dict(options);
      const longest = o.maxDelayTime === undefined ? 1 : double(o.maxDelayTime);
      if (!(longest > 0 && longest < 180)) fail('NotSupportedError', `The max delay time provided (${longest}) is outside the range (0, 180).`);
      super(TOKEN);
      const s = initNode(this, c, o, { past: new Array(Math.ceil(longest * c.rate / Q) + 3).fill(null), process: playDelay }, 'delay');
      s.delayTime = makeParam(s, 0, 0, Math.fround(longest));
      initParam(s.delayTime, o.delayTime);
    }
  }
  paramGetters(DelayNode, 'delay', ['delayTime']);
  finish(DelayNode, 'DelayNode');

  // ------------------------------------------------------------------ biquad
  const FILTERS = ['lowpass', 'highpass', 'bandpass', 'lowshelf', 'highshelf', 'peaking', 'notch', 'allpass'];
  const wire = gain => [gain, 0, 0, 0, 0];
  // b0, b1, b2, a1 and a2 over a0, for a frequency given as a part of Nyquist.
  // At the ends of the range, and at a Q of 0, the filter is its limit there.
  const biquad = (type, f, q, gain) => {
    const w = Math.PI * f, cos = Math.cos(w), sin = Math.sin(w), A = Math.pow(10, gain / 40), inside = f > 0 && f < 1;
    const over = (a0, a1, a2, b0, b1, b2) => [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0];
    if (type === 'lowpass' || type === 'highpass') {
      if (!inside) return wire((type === 'lowpass') === (f >= 1) ? 1 : 0);
      const alpha = sin / (2 * Math.pow(10, q / 20)), sign = type === 'lowpass' ? 1 : -1, b = (1 - sign * cos) / 2;
      return over(1 + alpha, -2 * cos, 1 - alpha, b, 2 * sign * b, b);
    }
    if (type === 'lowshelf' || type === 'highshelf') {
      const sign = type === 'lowshelf' ? 1 : -1;
      if (!inside) return wire((type === 'lowshelf') === (f >= 1) ? A * A : 1);
      const k = Math.sqrt(2 * A) * sin, up = A + 1, down = (A - 1) * sign;
      return over(up + down * cos + k, -2 * (down + up * cos), up + down * cos - k,
        A * (up - down * cos + k), 2 * A * (down - up * cos), A * (up - down * cos - k));
    }
    if (!inside) return wire(type === 'bandpass' ? 0 : 1);
    if (!(q > 0)) return wire(type === 'peaking' ? A * A : type === 'notch' ? 0 : type === 'allpass' ? -1 : 1);
    const alpha = sin / (2 * q);
    if (type === 'bandpass') return over(1 + alpha, -2 * cos, 1 - alpha, alpha, 0, -alpha);
    if (type === 'notch') return over(1 + alpha, -2 * cos, 1 - alpha, 1, -2 * cos, 1);
    if (type === 'allpass') return over(1 + alpha, -2 * cos, 1 - alpha, 1 - alpha, -2 * cos, 1 + alpha);
    return over(1 + alpha / A, -2 * cos, 1 - alpha / A, 1 + alpha * A, -2 * cos, 1 - alpha * A);
  };
  const cutoff = (s, frequency, detune) => {
    const nyquist = s.context.rate / 2;
    return Math.min(Math.max((detune ? frequency * Math.pow(2, detune / 1200) : frequency) / nyquist, 0), 1);
  };
  const playBiquad = (s, frame, n) => {
    const input = inputOf(s, frame, n);
    if (!input && !s.memory.some(m => m.some(v => Math.abs(v) > 1e-20))) { s.memory = []; return null; }
    const out = input || silence(s.memory.length);
    const frequency = paramSpan(s.frequency, frame, n), detune = paramSpan(s.detune, frame, n), q = paramSpan(s.Q, frame, n), gain = paramSpan(s.gain, frame, n);
    const fixed = [frequency, detune, q, gain].every(v => typeof v === 'number');
    const at = i => biquad(s.type, cutoff(s, valueOf(frequency, i), valueOf(detune, i)), valueOf(q, i), valueOf(gain, i));
    const steps = [];
    for (let i = 0; i < (fixed ? 1 : n); i++) steps[i] = at(i);
    s.memory.length = Math.min(s.memory.length, out.length);
    for (let c = 0; c < out.length; c++) {
      const data = out[c], memory = s.memory[c] || (s.memory[c] = [0, 0, 0, 0]);
      let [x1, x2, y1, y2] = memory, [b0, b1, b2, a1, a2] = steps[0];
      for (let i = 0; i < n; i++) {
        if (!fixed) [b0, b1, b2, a1, a2] = steps[i];
        const x = data[i], y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
        x2 = x1; x1 = x; y2 = y1; y1 = y;
        data[i] = y;
      }
      memory[0] = x1; memory[1] = x2; memory[2] = y1; memory[3] = y2;
    }
    return out;
  };
  class BiquadFilterNode extends AudioNode {
    constructor(context, options) {
      const c = contextArg(arguments, context, 'BiquadFilterNode'), o = dict(options);
      const type = o.type === undefined ? 'lowpass' : oneOf(o.type, FILTERS, 'BiquadFilterType');
      super(TOKEN);
      const s = initNode(this, c, o, { type, memory: [], process: playBiquad }, 'biquad');
      s.frequency = makeParam(s, 350, 0, c.rate / 2);
      s.detune = makeParam(s, 0, -153600, 153600);
      s.Q = makeParam(s, 1);
      s.gain = makeParam(s, 0, -MAXF, Math.fround(40 * Math.log10(MAXF)));
      for (const k of ['frequency', 'detune', 'Q', 'gain']) initParam(s[k], o[k]);
    }
    get type() { return slot(this, 'biquad').type; }
    set type(v) { const s = slot(this, 'biquad'), type = str(v); if (FILTERS.includes(type)) s.type = type; }
    getFrequencyResponse(frequencyHz, magResponse, phaseResponse) {
      const s = slot(this, 'biquad');
      need(3, arguments, "'getFrequencyResponse' on 'BiquadFilterNode'");
      for (const a of arguments) if ($.typedInfo(a, 0) < 0 || a[Symbol.toStringTag] !== 'Float32Array') throw new TypeError('The array is not a Float32Array.');
      const n = frequencyHz.length, nyquist = s.context.rate / 2;
      if (magResponse.length !== n || phaseResponse.length !== n) fail('InvalidAccessError', 'The arrays differ in length.');
      const [b0, b1, b2, a1, a2] = biquad(s.type, cutoff(s, this.frequency.value, this.detune.value), this.Q.value, this.gain.value);
      for (let i = 0; i < n; i++) {
        const f = frequencyHz[i] / nyquist;
        if (!(f >= 0 && f <= 1)) { magResponse[i] = phaseResponse[i] = NaN; continue; }
        const w = Math.PI * f, c1 = Math.cos(w), s1 = -Math.sin(w), c2 = Math.cos(2 * w), s2 = -Math.sin(2 * w);
        const re = b0 + b1 * c1 + b2 * c2, im = b1 * s1 + b2 * s2, dre = 1 + a1 * c1 + a2 * c2, dim = a1 * s1 + a2 * s2;
        magResponse[i] = Math.hypot(re, im) / Math.hypot(dre, dim);
        phaseResponse[i] = Math.atan2(im * dre - re * dim, re * dre + im * dim);
      }
    }
  }
  paramGetters(BiquadFilterNode, 'biquad', ['frequency', 'detune', 'Q', 'gain']);
  finish(BiquadFilterNode, 'BiquadFilterNode');

  // ------------------------------------------------------------------ panner
  const setAll = (s, names, values) => {
    const numbers = names.map((k, i) => float(values[i]));
    names.forEach((k, i) => setNow(s[k], numbers[i]));
  };
  const POSITION = ['positionX', 'positionY', 'positionZ'], ORIENTATION = ['orientationX', 'orientationY', 'orientationZ'];
  const FACING = ['forwardX', 'forwardY', 'forwardZ', 'upX', 'upY', 'upZ'];
  class AudioListener {
    constructor(token) { if (token !== TOKEN) illegal(); }
    setPosition(x, y, z) {
      const s = slot(this, 'listener');
      need(3, arguments, "'setPosition' on 'AudioListener'");
      setAll(s, POSITION, arguments);
    }
    setOrientation(x, y, z, xUp, yUp, zUp) {
      const s = slot(this, 'listener');
      need(6, arguments, "'setOrientation' on 'AudioListener'");
      setAll(s, FACING, arguments);
    }
  }
  paramGetters(AudioListener, 'listener', [...POSITION, ...FACING]);
  tag(AudioListener, 'AudioListener');
  const listenerOf = c => {
    if (!c.listener) {
      const s = c.listener = mark(new AudioListener(TOKEN), { context: c, params: [] }, 'listener');
      for (const k of [...POSITION, ...FACING]) s[k] = makeParam(s, k === 'forwardZ' ? -1 : k === 'upY' ? 1 : 0);
    }
    return c.listener;
  };
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const unit = a => { const m = Math.hypot(a[0], a[1], a[2]); return m > 0 ? [a[0] / m, a[1] / m, a[2] / m] : [0, 0, 0]; };
  const degrees = cos => Math.acos(Math.min(1, Math.max(-1, cos))) * 180 / Math.PI;
  // How far to the right of the listener's nose the source is.
  const azimuthOf = (toSource, forward, up) => {
    const source = unit(toSource), right = unit(cross(forward, up));
    if (!dot(source, source) || !dot(right, right)) return 0;
    const ahead = unit(forward), above = cross(right, ahead), height = dot(source, above);
    const level = unit([source[0] - above[0] * height, source[1] - above[1] * height, source[2] - above[2] * height]);
    let angle = degrees(dot(level, right));
    if (dot(level, ahead) < 0) angle = 360 - angle;
    return angle <= 270 ? 90 - angle : 450 - angle;
  };
  const distanceGain = (s, distance) => {
    const { refDistance: near, maxDistance: far, rolloffFactor: rolloff } = s;
    if (s.distanceModel === 'linear') {
      const low = Math.min(near, far), high = Math.max(near, far), f = Math.min(1, rolloff);
      return low === high ? 1 - f : 1 - f * (Math.min(Math.max(distance, low), high) - low) / (high - low);
    }
    if (near === 0) return 0;
    const d = Math.max(distance, near);
    return s.distanceModel === 'inverse' ? near / (near + rolloff * (d - near)) : Math.pow(d / near, -rolloff);
  };
  const coneGain = (s, toSource, facing) => {
    if (!dot(facing, facing) || !dot(toSource, toSource) || (s.coneInnerAngle === 360 && s.coneOuterAngle === 360)) return 1;
    const angle = degrees(-dot(unit(toSource), unit(facing))), inner = Math.abs(s.coneInnerAngle) / 2, outer = Math.abs(s.coneOuterAngle) / 2;
    if (angle <= inner) return 1;
    if (angle >= outer) return s.coneOuterGain;
    const x = (angle - inner) / (outer - inner);
    return 1 - x + s.coneOuterGain * x;
  };
  // The HRTF model is panned by equal power too: there are no recorded responses.
  const playPanner = (s, frame, n) => {
    const input = inputOf(s, frame, n);
    if (!input) return null;
    const ear = listenerOf(s.context), read = (o, names) => names.map(k => paramSpan(o[k], frame, n));
    const spans = [...read(s, POSITION), ...read(s, ORIENTATION), ...read(ear, POSITION), ...read(ear, FACING)];
    const fixed = spans.every(v => typeof v === 'number');
    const inL = input[0], inR = input[1], out = silence(2), outL = out[0], outR = out[1];
    let left = 0, right = 0, total = 0, azimuth = 0;
    for (let i = 0; i < n; i++) {
      if (i === 0 || !fixed) {
        const v = fixed ? spans : spans.map(p => valueOf(p, i)), toSource = [v[0] - v[6], v[1] - v[7], v[2] - v[8]];
        azimuth = azimuthOf(toSource, v.slice(9, 12), v.slice(12, 15));
        if (azimuth < -90) azimuth = -180 - azimuth;
        else if (azimuth > 90) azimuth = 180 - azimuth;
        const x = (inR ? (azimuth <= 0 ? (azimuth + 90) / 90 : azimuth / 90) : (azimuth + 90) / 180) * Math.PI / 2;
        left = Math.cos(x);
        right = Math.sin(x);
        total = Math.fround(distanceGain(s, Math.hypot(toSource[0], toSource[1], toSource[2])) * coneGain(s, toSource, v.slice(3, 6)));
      }
      const l = inL[i];
      if (!inR) { outL[i] = l * left; outR[i] = l * right; }
      else if (azimuth <= 0) { outL[i] = l + inR[i] * left; outR[i] = inR[i] * right; }
      else { outL[i] = l * left; outR[i] = inR[i] + l * right; }
      outL[i] *= total;
      outR[i] *= total;
    }
    return out;
  };
  const MODELS = ['equalpower', 'HRTF'], DISTANCES = ['linear', 'inverse', 'exponential'];
  const PANNER_NUMBERS = { refDistance: 1, maxDistance: 10000, rolloffFactor: 1, coneInnerAngle: 360, coneOuterAngle: 360, coneOuterGain: 0 };
  const setPannerNumber = (s, k, v) => {
    const n = double(v);
    if ((k === 'refDistance' || k === 'rolloffFactor') && n < 0) throw new RangeError(`The ${k} provided (${n}) is negative.`);
    if (k === 'maxDistance' && n <= 0) throw new RangeError(`The maxDistance provided (${n}) is not positive.`);
    if (k === 'coneOuterGain' && !(n >= 0 && n <= 1)) fail('InvalidStateError', `The coneOuterGain provided (${n}) is outside the range [0, 1].`);
    s[k] = n;
  };
  class PannerNode extends AudioNode {
    constructor(context, options) {
      const c = contextArg(arguments, context, 'PannerNode'), o = dict(options);
      super(TOKEN);
      const s = initNode(this, c, o, { ...PANNER_NUMBERS, stereo: true, channelCountMode: 'clamped-max', panningModel: 'equalpower', distanceModel: 'inverse', process: playPanner }, 'panner');
      if (o.panningModel !== undefined) s.panningModel = oneOf(o.panningModel, MODELS, 'PanningModelType');
      if (o.distanceModel !== undefined) s.distanceModel = oneOf(o.distanceModel, DISTANCES, 'DistanceModelType');
      for (const k of Object.keys(PANNER_NUMBERS)) if (o[k] !== undefined) setPannerNumber(s, k, o[k]);
      for (const k of [...POSITION, ...ORIENTATION]) { s[k] = makeParam(s, k === 'orientationX' ? 1 : 0); initParam(s[k], o[k]); }
    }
    get panningModel() { return slot(this, 'panner').panningModel; }
    set panningModel(v) { const s = slot(this, 'panner'), model = str(v); if (MODELS.includes(model)) s.panningModel = model; }
    get distanceModel() { return slot(this, 'panner').distanceModel; }
    set distanceModel(v) { const s = slot(this, 'panner'), model = str(v); if (DISTANCES.includes(model)) s.distanceModel = model; }
    setPosition(x, y, z) {
      const s = slot(this, 'panner');
      need(3, arguments, "'setPosition' on 'PannerNode'");
      setAll(s, POSITION, arguments);
    }
    setOrientation(x, y, z) {
      const s = slot(this, 'panner');
      need(3, arguments, "'setOrientation' on 'PannerNode'");
      setAll(s, ORIENTATION, arguments);
    }
  }
  paramGetters(PannerNode, 'panner', [...POSITION, ...ORIENTATION]);
  for (const k of Object.keys(PANNER_NUMBERS))
    getter(PannerNode, { [k]: { get() { return slot(this, 'panner')[k]; }, set(v) { setPannerNumber(slot(this, 'panner'), k, v); } } });
  finish(PannerNode, 'PannerNode');

  // --------------------------------------------------------------- convolver
  // Fourier transforms of a power of two. The forward one leaves its result in
  // bit-reversed order and the inverse one takes it so: products need no order.
  const turns = new Map();
  const turnsOf = size => {
    let t = turns.get(size);
    if (!t) {
      t = { cos: new Float64Array(size / 2), sin: new Float64Array(size / 2) };
      for (let i = 0; i < size / 2; i++) { t.cos[i] = Math.cos(2 * Math.PI * i / size); t.sin[i] = Math.sin(2 * Math.PI * i / size); }
      turns.set(size, t);
    }
    return t;
  };
  const transform = (re, im) => {
    const size = re.length, { cos, sin } = turnsOf(size);
    for (let half = size >> 1, step = 1; half; half >>= 1, step <<= 1)
      for (let j = 0; j < half; j++) {
        const wr = cos[j * step], wi = sin[j * step];
        for (let a = j; a < size; a += 2 * half) {
          const b = a + half, ar = re[a], ai = im[a], br = re[b], bi = im[b], x = ar - br, y = ai - bi;
          re[a] = ar + br; im[a] = ai + bi;
          re[b] = x * wr + y * wi; im[b] = y * wr - x * wi;
        }
      }
  };
  const untransform = (re, im) => {
    const size = re.length, { cos, sin } = turnsOf(size);
    for (let half = 1, step = size >> 1; step; half <<= 1, step >>= 1)
      for (let j = 0; j < half; j++) {
        const wr = cos[j * step], wi = sin[j * step];
        for (let a = j; a < size; a += 2 * half) {
          const b = a + half, ar = re[a], ai = im[a], br = re[b], bi = im[b], x = br * wr - bi * wi, y = br * wi + bi * wr;
          re[a] = ar + x; im[a] = ai + y;
          re[b] = ar - x; im[b] = ai - y;
        }
      }
  };
  // The spectrum of `size` frames of two real signals, one in each part of a
  // complex number, followed by as many zeros.
  const spectrum = (left, right, from, size) => {
    const re = new Float64Array(2 * size), im = new Float64Array(2 * size);
    if (left) for (let i = Math.min(size, left.length - from) - 1; i >= 0; i--) re[i] = left[from + i];
    if (right) for (let i = Math.min(size, right.length - from) - 1; i >= 0; i--) im[i] = right[from + i];
    transform(re, im);
    return { re, im };
  };
  // A response is cut into parts that grow with their distance from its start:
  // [part length, first frame, end]. A part's input is complete before the
  // first frame of output it affects.
  const STAGES = [[Q, 0, 1024], [1024, 1024, 8192], [8192, 8192, Infinity]];
  // Each filter turns one real or paired input into the left output (its real
  // part) and the right one (its imaginary part).
  const responseOf = (data, scale) => {
    const length = data[0].length, h = data.map(c => c.map(v => v * scale)), stages = [];
    let filters;
    if (h.length === 1) filters = { pair: [h[0], null] };
    else {
      const [ll, lr, rl, rr] = h.length === 2 ? [h[0], null, null, h[1]] : h;
      filters = { left: [ll, lr], right: [rl, rr], both: h.length === 2 ? h : [ll.map((v, i) => v + rl[i]), lr.map((v, i) => v + rr[i])] };
    }
    for (const [size, start, end] of STAGES) {
      if (start >= length) break;
      const parts = [];
      for (let at = start; at < Math.min(end, length); at += size) {
        const part = {};
        for (const k of Object.keys(filters)) part[k] = spectrum(filters[k][0], filters[k][1], at, size);
        parts.push(part);
      }
      stages.push({ size, start, parts });
    }
    return { length, stages, channels: h.length };
  };
  const newRun = (response, frame) => {
    const longest = response.stages[response.stages.length - 1].size, room = 4 * longest;
    return { frame, at: 0, until: 0, stereoUntil: 0, left: new Float64Array(room), right: new Float64Array(room),
      stages: response.stages.map(stage => ({ stage, inL: new Float64Array(stage.size), inR: new Float64Array(stage.size), heard: false, wide: false, past: [] })) };
  };
  // A full block of input goes through its stage, and what comes out is added
  // to the output that is still to be played.
  const convolveBlock = (run, r, end) => {
    const { size, start, parts } = r.stage;
    const block = {};
    if (r.heard) {
      if (parts[0].pair) block.pair = spectrum(r.inL, r.inR, 0, size);
      else if (r.wide) { block.left = spectrum(r.inL, null, 0, size); block.right = spectrum(r.inR, null, 0, size); }
      else block.both = spectrum(r.inL, null, 0, size);
    }
    r.past.unshift(block);
    if (r.past.length > parts.length) r.past.pop();
    r.heard = r.wide = false;
    const re = new Float64Array(2 * size), im = new Float64Array(2 * size);
    let any = false;
    for (let k = 0; k < r.past.length; k++)
      for (const name of Object.keys(r.past[k])) {
        const x = r.past[k][name], h = parts[k][name], xr = x.re, xi = x.im, hr = h.re, hi = h.im;
        any = true;
        for (let i = 0; i < 2 * size; i++) { const a = xr[i], b = xi[i], c = hr[i], d = hi[i]; re[i] += a * c - b * d; im[i] += a * d + b * c; }
      }
    if (!any) return;
    untransform(re, im);
    const { left, right } = run, mask = left.length - 1, from = end - size + start, scale = 1 / (2 * size);
    for (let i = 0; i < 2 * size; i++) { const at = (from + i) & mask; left[at] += re[i] * scale; right[at] += im[i] * scale; }
  };
  const playConvolver = (s, frame, n) => {
    const input = inputOf(s, frame, n), response = s.response;
    if (!response) return null;
    if (s.run && s.run.frame !== frame) s.run = null;
    if (!input && !(s.run && s.run.at < s.run.until)) { s.run = null; return null; }
    const run = s.run || (s.run = newRun(response, frame)), at = run.at;
    if (input) {
      const inL = input[0], inR = input[1] || (response.channels === 1 && s.channelInterpretation === 'discrete' ? silence(1)[0] : inL);
      run.until = at + Q + response.length;
      if (input.length > 1) run.stereoUntil = run.until;
      for (const r of run.stages) {
        const to = at % r.stage.size;
        for (let i = 0; i < Q; i++) { r.inL[to + i] = inL[i]; r.inR[to + i] = inR[i]; }
        r.heard = true;
        if (input.length > 1) r.wide = true;
      }
    } else for (const r of run.stages) { const to = at % r.stage.size; r.inL.fill(0, to, to + Q); r.inR.fill(0, to, to + Q); }
    run.at += Q;
    run.frame += Q;
    for (const r of run.stages) if (run.at % r.stage.size === 0) convolveBlock(run, r, run.at);
    const out = silence(response.channels > 1 || at < run.stereoUntil ? 2 : 1), from = at & (run.left.length - 1);
    for (let i = 0; i < Q; i++) {
      out[0][i] = run.left[from + i];
      if (out.length > 1) out[1][i] = run.right[from + i];
      run.left[from + i] = run.right[from + i] = 0;
    }
    return out;
  };
  const loudness = b => {
    let power = 0;
    for (const c of b.data) for (let i = 0; i < c.length; i++) power += c[i] * c[i];
    power = Math.sqrt(power / (b.data.length * b.length));
    if (!(power >= 0.000125 && power < Infinity)) power = 0.000125;
    return 0.00125 / power * 44100 / b.rate * (b.data.length === 4 ? 0.5 : 1);
  };
  class ConvolverNode extends AudioNode {
    constructor(context, options) {
      const c = contextArg(arguments, context, 'ConvolverNode'), o = dict(options);
      super(TOKEN);
      initNode(this, c, o, { stereo: true, channelCountMode: 'clamped-max', buffer: null, normalize: !o.disableNormalization, response: null, run: null, process: playConvolver }, 'convolver');
      if (o.buffer !== undefined) this.buffer = o.buffer;
    }
    get buffer() { return slot(this, 'convolver').buffer; }
    set buffer(v) {
      const s = slot(this, 'convolver'), buffer = v ?? null;
      let response = null;
      if (buffer !== null) {
        const b = slot(buffer, 'buffer');
        if (![1, 2, 4].includes(b.data.length)) fail('NotSupportedError', `The buffer must have 1, 2, or 4 channels, not ${b.data.length}.`);
        if (b.rate !== s.context.rate) fail('NotSupportedError', `The buffer sample rate of ${b.rate} does not match the context rate of ${s.context.rate} Hz.`);
        // A buffer with a transferred channel has no content.
        if (b.data.every(c => c.length === b.length)) response = responseOf(b.data.map(c => Float64Array.from(c)), s.normalize ? loudness(b) : 1);
      }
      s.buffer = buffer;
      s.response = response;
      s.run = null;
    }
    get normalize() { return slot(this, 'convolver').normalize; }
    set normalize(v) { slot(this, 'convolver').normalize = !!v; }
  }
  finish(ConvolverNode, 'ConvolverNode');

  // ----------------------------------------------------------------- sources
  const endSource = s => {
    if (s.ended) return;
    s.ended = true;
    s.context.live.delete(s);
    emit(s.owner, 'ended');
  };
  // With no device to drain it, a realtime source ends by the context clock.
  const watch = s => {
    const c = s.context;
    if (c.offline) return;
    clearTimeout(s.timer);
    if (s.ended || s.startTime === null) return;
    let end = s.stopTime;
    if (s.kinds.includes('bufferSource') && s.data && !s.loop) {
      const rate = Math.abs(s.playbackRate.current * Math.pow(2, s.detune.current / 1200));
      const span = Math.min(s.duration, Math.max(0, s.data[0].length / s.bufferRate - s.skip));
      if (rate > 0) end = Math.min(end, s.startTime + span / rate);
    }
    if (end === Infinity) return;
    s.timer = setTimeout(() => {
      clockTo(c);
      if (c.state === 'closed') return;
      if (c.frame / c.rate >= end) endSource(s);
      else if (c.state === 'running') watch(s);
    }, Math.max(4, (end - c.frame / c.rate) * 1000 + 4));
  };
  class AudioScheduledSourceNode extends AudioNode {
    constructor(token) { if (token !== TOKEN) illegal(); super(TOKEN); }
    start(when = 0) {
      const s = slot(this, 'source');
      startSource(s, when, 0, undefined);
    }
    stop(when = 0) {
      const s = slot(this, 'source'), t = time(when);
      if (s.startTime === null) fail('InvalidStateError', "Failed to execute 'stop' on 'AudioScheduledSourceNode': cannot call stop without calling start first.");
      s.stopTime = t;
      clockTo(s.context);
      watch(s);
    }
  }
  const startSource = (s, when, offset, duration) => {
    if (s.startTime !== null) fail('InvalidStateError', "Failed to execute 'start' on 'AudioScheduledSourceNode': cannot call start more than once.");
    const t = time(when), o = time(offset), d = duration === undefined ? Infinity : time(duration);
    s.startTime = t;
    s.skip = o;
    s.duration = d;
    s.context.changed = true;
    acquire(s);
    clockTo(s.context);
    if (s.context.state !== 'closed') s.context.live.add(s);
    watch(s);
  };
  onHandlers(AudioScheduledSourceNode.prototype, ['ended']);
  tag(AudioScheduledSourceNode, 'AudioScheduledSourceNode');
  const sourceFields = { numberOfInputs: 0, startTime: null, stopTime: Infinity, skip: 0, duration: Infinity, ended: false, timer: 0 };
  // The frames of this quantum during which a source is scheduled to play.
  const schedule = (s, frame, n) => {
    if (s.ended || s.startTime === null) return null;
    const rate = s.context.rate;
    const first = Math.max(0, Math.ceil(s.startTime * rate - 1e-7) - frame);
    const stop = s.stopTime === Infinity ? Infinity : Math.ceil(s.stopTime * rate - 1e-7) - frame;
    return { first, last: Math.min(n, stop), stopped: stop <= n };
  };

  const acquire = s => {
    if (s.startTime === null || !s.buffer) return;
    const b = slot(s.buffer, 'buffer');
    s.data = b.data.map(c => { const copy = new F32(b.length); for (let i = 0; i < c.length; i++) copy[i] = c[i]; return copy; });
    s.bufferRate = b.rate;
  };
  const playBuffer = (s, frame, n) => {
    const w = schedule(s, frame, n);
    if (!w) return null;
    const rateP = paramValues(s.playbackRate, frame, n)[0], detune = paramValues(s.detune, frame, n)[0];
    if (w.first >= w.last || !s.data) { if (w.stopped) endSource(s); return null; }
    const data = s.data, length = data[0].length, sr = s.bufferRate;
    const step = rateP * Math.pow(2, detune / 1200) * sr / s.context.rate;
    let from = 0, to = length;
    if (s.loop && s.loopStart >= 0 && s.loopEnd > 0 && s.loopStart < s.loopEnd) {
      from = Math.min(s.loopStart * sr, length);
      to = Math.min(s.loopEnd * sr, length);
    }
    const out = silence(data.length), limit = s.duration === Infinity ? Infinity : s.duration * sr;
    if (s.position === undefined) {
      // The first frame may fall after the requested start time.
      const late = Math.max(0, (frame + w.first) / s.context.rate - s.startTime) * sr * (step < 0 ? -1 : 1);
      let p = Math.min(s.skip * sr, length);
      if (s.loop && step >= 0 && p >= to) p = from;
      if (s.loop && step < 0 && p < from) p = to;
      s.position = p + (Math.abs(late) < 1e-6 ? 0 : late);
      s.played = 0;
    }
    let done = false;
    for (let i = w.first; i < w.last; i++) {
      let p = s.position;
      if (s.loop && to > from) {
        if (step >= 0 && p >= to) p = from + (p - from) % (to - from);
        else if (step < 0 && p < from) p = to - (from - p) % (to - from);
        s.position = p;
      }
      if (p >= length || p < 0 || s.played >= limit - 1e-7) {
        if (!(p === length && step < 0)) { done = true; break; }
      }
      let k = Math.floor(p + 1e-7), x = p - k;
      if (x < 1e-7) x = 0;
      if (k >= length) { k = length - 1; x = 0; }
      let next = k + 1;
      if (s.loop && next >= to) next = Math.floor(from);
      else if (next >= length) next = k;
      for (let c = 0; c < data.length; c++) out[c][i] = x ? data[c][k] + (data[c][next] - data[c][k]) * x : data[c][k];
      s.position = p + step;
      s.played += Math.abs(step);
    }
    const past = !s.loop && (step > 0 ? s.position >= length - 1e-7 : step < 0 && s.position < 0);
    if (done || past || s.played >= limit - 1e-7 || w.stopped) endSource(s);
    return out;
  };
  class AudioBufferSourceNode extends AudioScheduledSourceNode {
    constructor(context, options) {
      const c = contextArg(arguments, context, 'AudioBufferSourceNode'), o = dict(options);
      super(TOKEN);
      const s = initNode(this, c, o, { ...sourceFields, buffer: null, bufferSet: false, data: null, bufferRate: 0,
        loop: false, loopStart: 0, loopEnd: 0, position: undefined, played: 0, process: playBuffer }, 'source', 'bufferSource');
      s.playbackRate = makeParam(s, 1, -MAXF, MAXF, 'k-rate', true);
      s.detune = makeParam(s, 0, -MAXF, MAXF, 'k-rate', true);
      initParam(s.playbackRate, o.playbackRate);
      initParam(s.detune, o.detune);
      if (o.loop !== undefined) s.loop = !!o.loop;
      if (o.loopStart !== undefined) s.loopStart = double(o.loopStart);
      if (o.loopEnd !== undefined) s.loopEnd = double(o.loopEnd);
      if (o.buffer !== undefined) this.buffer = o.buffer;
    }
    get buffer() { return slot(this, 'bufferSource').buffer; }
    set buffer(v) {
      const s = slot(this, 'bufferSource'), b = v ?? null;
      if (b !== null) {
        slot(b, 'buffer');
        if (s.bufferSet) fail('InvalidStateError', "Failed to set the 'buffer' property on 'AudioBufferSourceNode': Cannot set buffer to non-null after it has been already been set to a non-null buffer");
        s.bufferSet = true;
      }
      s.buffer = b;
      if (b === null) s.data = null;
      else acquire(s);
      watch(s);
    }
    get playbackRate() { return slot(this, 'bufferSource').playbackRate.owner; }
    get detune() { return slot(this, 'bufferSource').detune.owner; }
    get loop() { return slot(this, 'bufferSource').loop; }
    set loop(v) { const s = slot(this, 'bufferSource'); s.loop = !!v; watch(s); }
    get loopStart() { return slot(this, 'bufferSource').loopStart; }
    set loopStart(v) { slot(this, 'bufferSource').loopStart = double(v); }
    get loopEnd() { return slot(this, 'bufferSource').loopEnd; }
    set loopEnd(v) { slot(this, 'bufferSource').loopEnd = double(v); }
    start(when = 0, offset = 0, duration) {
      startSource(slot(this, 'bufferSource'), when, offset, duration);
    }
  }
  Object.defineProperty(AudioBufferSourceNode, 'length', { value: 1, configurable: true });
  tag(AudioBufferSourceNode, 'AudioBufferSourceNode');

  class ConstantSourceNode extends AudioScheduledSourceNode {
    constructor(context, options) {
      const c = contextArg(arguments, context, 'ConstantSourceNode'), o = dict(options);
      super(TOKEN);
      const s = initNode(this, c, o, { ...sourceFields, process: playConstant }, 'source', 'constantSource');
      s.offset = makeParam(s, 1);
      initParam(s.offset, o.offset);
    }
  }
  const playConstant = (s, frame, n) => {
    const w = schedule(s, frame, n);
    if (!w) return null;
    const offset = paramSpan(s.offset, frame, n);
    let out = null;
    if (w.first < w.last) {
      out = silence(1);
      for (let i = w.first; i < w.last; i++) out[0][i] = valueOf(offset, i);
    }
    if (w.stopped) endSource(s);
    return out;
  };
  paramGetters(ConstantSourceNode, 'constantSource', ['offset']);
  finish(ConstantSourceNode, 'ConstantSourceNode');

  class PeriodicWave {
    constructor(context, options) {
      contextArg(arguments, context, 'PeriodicWave');
      const o = dict(options);
      const read = v => (v === undefined ? undefined : Array.from(v, float));
      let real = read(o.real), imag = read(o.imag);
      if (real && imag && real.length !== imag.length) fail('IndexSizeError', 'The real and imaginary arrays differ in length.');
      const length = real ? real.length : imag ? imag.length : 2;
      if (length < 2) fail('IndexSizeError', 'A periodic wave needs at least two coefficients.');
      real = real || new Array(length).fill(0);
      imag = imag || new Array(length).fill(0);
      if (o.real === undefined && o.imag === undefined) imag[1] = 1;
      let scale = 1;
      if (!o.disableNormalization) {
        let peak = 0;
        for (let i = 0; i < 2048; i++) peak = Math.max(peak, Math.abs(harmonics(real, imag, i / 2048)));
        if (peak > 0) scale = 1 / peak;
      }
      mark(this, { real, imag, scale }, 'wave');
    }
  }
  const harmonics = (real, imag, phase) => {
    let v = 0;
    for (let k = 1; k < real.length; k++) { const a = 2 * Math.PI * k * phase; v += real[k] * Math.cos(a) + imag[k] * Math.sin(a); }
    return v;
  };
  Object.defineProperty(PeriodicWave, 'length', { value: 1, configurable: true });
  tag(PeriodicWave, 'PeriodicWave');

  const WAVES = {
    sine: p => Math.sin(2 * Math.PI * p),
    square: p => (p < 0.5 ? 1 : -1),
    sawtooth: p => (p < 0.5 ? 2 * p : 2 * p - 2),
    triangle: p => (p < 0.25 ? 4 * p : p < 0.75 ? 2 - 4 * p : 4 * p - 4),
  };
  const playOscillator = (s, frame, n) => {
    const w = schedule(s, frame, n);
    if (!w) return null;
    const frequency = paramValues(s.frequency, frame, n), detune = paramValues(s.detune, frame, n);
    if (w.first >= w.last) { if (w.stopped) endSource(s); return null; }
    const out = silence(1), rate = s.context.rate, wave = s.wave;
    const shape = s.type === 'custom' ? p => harmonics(wave.real, wave.imag, p) * wave.scale : WAVES[s.type];
    for (let i = w.first; i < w.last; i++) {
      out[0][i] = shape(s.phase);
      let p = s.phase + frequency[i] * (detune[i] ? Math.pow(2, detune[i] / 1200) : 1) / rate;
      p -= Math.floor(p);
      s.phase = p > 1 - 1e-9 ? 0 : p;
    }
    if (w.stopped) endSource(s);
    return out;
  };
  const TYPES = ['sine', 'square', 'sawtooth', 'triangle', 'custom'];
  class OscillatorNode extends AudioScheduledSourceNode {
    constructor(context, options) {
      const c = contextArg(arguments, context, 'OscillatorNode'), o = dict(options);
      super(TOKEN);
      const s = initNode(this, c, o, { ...sourceFields, type: 'sine', wave: null, phase: 0, process: playOscillator }, 'source', 'oscillator');
      s.frequency = makeParam(s, 440, -c.rate / 2, c.rate / 2);
      s.detune = makeParam(s, 0, -153600, 153600);
      initParam(s.frequency, o.frequency);
      initParam(s.detune, o.detune);
      if (o.periodicWave !== undefined) this.setPeriodicWave(o.periodicWave);
      else if (o.type !== undefined) {
        if (oneOf(o.type, TYPES, 'OscillatorType') === 'custom') fail('InvalidStateError', 'A custom oscillator needs a PeriodicWave.');
        this.type = o.type;
      }
    }
    get type() { return slot(this, 'oscillator').type; }
    set type(v) {
      const s = slot(this, 'oscillator'), type = str(v);
      if (!TYPES.includes(type)) return;
      if (type === 'custom') fail('InvalidStateError', "'type' cannot be set directly to 'custom'. Use setPeriodicWave() to create a custom Oscillator type.");
      s.type = type;
    }
    get frequency() { return slot(this, 'oscillator').frequency.owner; }
    get detune() { return slot(this, 'oscillator').detune.owner; }
    setPeriodicWave(periodicWave) {
      const s = slot(this, 'oscillator');
      need(1, arguments, "'setPeriodicWave' on 'OscillatorNode'");
      s.wave = slot(periodicWave, 'wave');
      s.type = 'custom';
    }
  }
  Object.defineProperty(OscillatorNode, 'length', { value: 1, configurable: true });
  tag(OscillatorNode, 'OscillatorNode');

  // ---------------------------------------------------------------- decoding
  const decodeWav = (buffer, rate) => {
    const view = new DV(buffer), size = $.bufferLength(buffer);
    const id = at => String.fromCharCode(view.getUint8(at), view.getUint8(at + 1), view.getUint8(at + 2), view.getUint8(at + 3));
    if (size < 12 || id(0) !== 'RIFF' || id(8) !== 'WAVE') return null;
    let format = null, data = null;
    for (let at = 12; at + 8 <= size;) {
      const name = id(at), length = view.getUint32(at + 4, true), body = at + 8;
      if (name === 'fmt ' && length >= 16 && body + 16 <= size) {
        let tagNo = view.getUint16(body, true);
        if (tagNo === 0xfffe && length >= 40 && body + 26 <= size) tagNo = view.getUint16(body + 24, true);
        format = { tag: tagNo, channels: view.getUint16(body + 2, true), rate: view.getUint32(body + 4, true),
          align: view.getUint16(body + 12, true), bits: view.getUint16(body + 14, true) };
      } else if (name === 'data') data = { at: body, length: Math.min(length, size - body) };
      at = body + length + (length & 1);
    }
    if (!format || !data) return null;
    const { tag: kind, channels, bits, align } = format, width = bits / 8;
    if (!((kind === 1 && [8, 16, 24, 32].includes(bits)) || (kind === 3 && (bits === 32 || bits === 64)))) return null;
    if (!(channels >= 1 && channels <= 32) || align < channels * width || !format.rate) return null;
    const frames = Math.floor(data.length / align);
    if (!frames) return null;
    // Whole samples are elements of a typed array when the frames keep to its
    // grid. A copy starts on it if the data in the file doesn't.
    const Samples = kind === 3 ? (bits === 32 ? F32 : F64) : bits === 8 ? U8 : bits === 16 ? I16 : bits === 32 ? I32 : null;
    let samples = null;
    if (Samples && align % width === 0) {
      let from = buffer, at = data.at;
      if (at % width) {
        from = $.buffer(frames * align, ArrayBuffer.prototype);
        $.bytesCopy(buffer, at, from, 0, frames * align);
        at = 0;
      }
      samples = new Samples(from, at, frames * align / width);
    }
    const step = align / width, zero = bits === 8 ? 128 : 0, full = kind === 3 ? 1 : 2 ** (bits - 1);
    const read = kind === 3 ? (bits === 32 ? p => view.getFloat32(p, true) : p => view.getFloat64(p, true))
      : bits === 8 ? p => (view.getUint8(p) - 128) / 128
      : bits === 16 ? p => view.getInt16(p, true) / 32768
      : bits === 24 ? p => (view.getUint16(p, true) | (view.getInt8(p + 2) << 16)) / 8388608
      : p => view.getInt32(p, true) / 2147483648;
    const length = Math.max(1, Math.round(frames * rate / format.rate));
    const out = makeBuffer(channels, length, rate), ratio = format.rate / rate;
    for (let c = 0; c < channels; c++) {
      const to = out.getChannelData(c), sample = i => read(data.at + i * align + c * width);
      for (let i = 0; i < length; i++) {
        const p = i * ratio, k = Math.min(frames - 1, Math.floor(p)), x = p - k;
        const a = samples ? (samples[k * step + c] - zero) / full : sample(k);
        to[i] = x && k + 1 < frames ? a + ((samples ? (samples[(k + 1) * step + c] - zero) / full : sample(k + 1)) - a) * x : a;
      }
    }
    return out;
  };

  // ---------------------------------------------------------------- contexts
  const clockTo = c => {
    if (c.offline || c.state !== 'running') return;
    const now = dateNow();
    c.elapsed += Math.max(0, now - c.since);
    c.since = now;
    c.frame = Math.floor(c.elapsed * c.rate / 1000 / Q) * Q;
  };
  const changeState = (c, state) => {
    if (c.state === state) return;
    c.state = state;
    emit(c.owner, 'statechange');
  };
  // A method that returns a promise reports a bad receiver through it.
  const promised = f => { try { return f(); } catch (e) { return Promise.reject(e); } };
  const rejected = (name, message) => Promise.reject(new DOMException(message, name));
  class BaseAudioContext extends EventTarget {
    constructor(token) { if (token !== TOKEN) illegal(); super(); }
    get destination() { return slot(this, 'context').destination.owner; }
    get sampleRate() { return slot(this, 'context').rate; }
    get currentTime() { const c = slot(this, 'context'); clockTo(c); return c.frame / c.rate; }
    get state() { return slot(this, 'context').state; }
    get listener() { return listenerOf(slot(this, 'context')).owner; }
    createBuffer(numberOfChannels, length, sampleRate) {
      slot(this, 'context');
      need(3, arguments, "'createBuffer' on 'BaseAudioContext'");
      return makeBuffer(numberOfChannels, length, sampleRate);
    }
    createBufferSource() { slot(this, 'context'); return new AudioBufferSourceNode(this); }
    createGain() { slot(this, 'context'); return new GainNode(this); }
    createConstantSource() { slot(this, 'context'); return new ConstantSourceNode(this); }
    createChannelMerger(numberOfInputs = 6) { slot(this, 'context'); return new ChannelMergerNode(this, { numberOfInputs }); }
    createChannelSplitter(numberOfOutputs = 6) { slot(this, 'context'); return new ChannelSplitterNode(this, { numberOfOutputs }); }
    createDelay(maxDelayTime = 1) { slot(this, 'context'); return new DelayNode(this, { maxDelayTime }); }
    createBiquadFilter() { slot(this, 'context'); return new BiquadFilterNode(this); }
    createPanner() { slot(this, 'context'); return new PannerNode(this); }
    createConvolver() { slot(this, 'context'); return new ConvolverNode(this); }
    createOscillator() { slot(this, 'context'); return new OscillatorNode(this); }
    createPeriodicWave(real, imag, constraints) {
      slot(this, 'context');
      need(2, arguments, "'createPeriodicWave' on 'BaseAudioContext'");
      return new PeriodicWave(this, { real, imag, disableNormalization: !!constraints?.disableNormalization });
    }
    decodeAudioData(audioData, successCallback, errorCallback) {
      return promised(() => {
        const c = slot(this, 'context');
        need(1, arguments, "'decodeAudioData' on 'BaseAudioContext'");
        if (!isBuffer(audioData, false)) throw new TypeError("Failed to execute 'decodeAudioData' on 'BaseAudioContext': parameter 1 is not of type 'ArrayBuffer'.");
        for (const f of [successCallback, errorCallback])
          if (f !== undefined && f !== null && typeof f !== 'function') throw new TypeError("Failed to execute 'decodeAudioData' on 'BaseAudioContext': The callback provided is not a function.");
        const report = (f, value) => { if (f) { try { Reflect.apply(f, undefined, [value]); } catch (e) { task(() => { throw e; }); } } };
        if ($.bufferInfo(audioData, 0)) {
          const e = new DOMException('Cannot decode detached ArrayBuffer', 'DataCloneError');
          task(() => report(errorCallback, e));
          return Promise.reject(e);
        }
        const bytes = $.transfer(audioData);
        return new Promise((resolve, reject) => task(() => {
          let out = null;
          try { out = decodeWav(bytes, c.rate); } catch { out = null; }
          if (out) { resolve(out); report(successCallback, out); return; }
          const e = new DOMException('Unable to decode audio data', 'EncodingError');
          reject(e);
          report(errorCallback, e);
        }));
      });
    }
  }
  onHandlers(BaseAudioContext.prototype, ['statechange']);
  tag(BaseAudioContext, 'BaseAudioContext');
  const initContext = (context, rate, offline, channels) => {
    const c = mark(context, { rate, offline, state: 'suspended', frame: 0, live: new Set(), writes: [], changed: true, listener: null, elapsed: 0, since: 0 }, 'context');
    const d = new AudioDestinationNode(TOKEN);
    c.destination = initNode(d, c, {}, { numberOfOutputs: 0, channelCount: channels, channelCountMode: 'explicit',
      maxChannelCount: offline ? channels : 2, process: inputOf }, 'destination');
    c.destination.destination = true;
    return c;
  };

  class AudioContext extends BaseAudioContext {
    constructor(options = undefined) {
      const o = dict(options);
      let rate = 48000;
      if (o.sampleRate !== undefined) { rate = float(o.sampleRate); checkShape(1, 1, rate); }
      if (o.latencyHint !== undefined && typeof o.latencyHint !== 'number') oneOf(o.latencyHint, ['balanced', 'interactive', 'playback'], 'AudioContextLatencyCategory');
      super(TOKEN);
      const c = initContext(this, rate, false, 2);
      c.kinds.push('realtime');
      // It starts on its own shortly, unless the page has suspended it.
      c.pending = true;
      task(() => { if (c.pending && c.state === 'suspended') { c.since = dateNow(); changeState(c, 'running'); for (const s of c.live) watch(s); } });
    }
    get baseLatency() { const c = slot(this, 'realtime'); return Q / c.rate; }
    get outputLatency() { slot(this, 'realtime'); return 0; }
    getOutputTimestamp() {
      const c = slot(this, 'realtime');
      clockTo(c);
      return { contextTime: c.frame / c.rate, performanceTime: c.frame ? K.performance.now() : 0 };
    }
    resume() {
      return promised(() => {
        const c = slot(this, 'realtime');
        if (c.state === 'closed') return rejected('InvalidStateError', 'Cannot resume a closed AudioContext.');
        c.pending = false;
        if (c.state !== 'running') { c.since = dateNow(); changeState(c, 'running'); for (const s of c.live) watch(s); }
        return new Promise(resolve => task(() => resolve()));
      });
    }
    suspend() {
      return promised(() => {
        const c = slot(this, 'realtime');
        if (c.state === 'closed') return rejected('InvalidStateError', 'Cannot suspend a closed AudioContext.');
        c.pending = false;
        clockTo(c);
        changeState(c, 'suspended');
        return new Promise(resolve => task(() => resolve()));
      });
    }
    close() {
      return promised(() => {
        const c = slot(this, 'realtime');
        if (c.state === 'closed') return rejected('InvalidStateError', 'Cannot close a closed AudioContext.');
        clockTo(c);
        for (const s of c.live) clearTimeout(s.timer);
        c.live.clear();
        changeState(c, 'closed');
        return new Promise(resolve => task(() => resolve()));
      });
    }
  }
  Object.defineProperty(AudioContext, 'length', { value: 0, configurable: true });
  tag(AudioContext, 'AudioContext');

  class OfflineAudioCompletionEvent extends Event {
    constructor(type, eventInitDict) {
      need(2, arguments, "'OfflineAudioCompletionEvent'");
      const o = dict(eventInitDict), buffer = o.renderedBuffer;
      slot(buffer, 'buffer');
      super(type, o);
      mark(this, { buffer }, 'completion');
    }
    get renderedBuffer() { return slot(this, 'completion').buffer; }
  }
  tag(OfflineAudioCompletionEvent, 'OfflineAudioCompletionEvent');

  const render = c => {
    if (c.state !== 'running') return;
    const d = c.destination, out = c.rendered;
    while (c.frame < c.length) {
      const stop = c.suspends.get(c.frame);
      if (stop) {
        c.suspends.delete(c.frame);
        changeState(c, 'suspended');
        stop();
        return;
      }
      const frame = c.frame, n = Math.min(Q, c.length - frame);
      if (c.changed) arrange(c);
      const signal = pull(d, frame, n);
      // Sources play, and end, whether or not they reach the destination.
      for (const s of [...c.live]) pull(s, frame, n);
      // Reading one split delay's input can bring in another.
      for (const d of c.writes) writeDelay(d, frame, n);
      c.writes.length = 0;
      if (signal) for (let ch = 0; ch < out.length; ch++) { const to = out[ch], from = signal[ch]; for (let i = 0; i < n; i++) to[frame + i] = from[i]; }
      c.frame += Q;
    }
    c.live.clear();
    c.state = 'closed';
    // Queued behind any ended events of the last quantum.
    task(() => {
      fire(c.owner, new Event('statechange'));
      c.resolve(c.buffer);
      task(() => fire(c.owner, new OfflineAudioCompletionEvent('complete', { renderedBuffer: c.buffer })));
    });
  };
  class OfflineAudioContext extends BaseAudioContext {
    constructor(contextOptions) {
      need(1, arguments, "'OfflineAudioContext'");
      let channels, length, rate;
      if (arguments.length === 1) {
        const o = dict(contextOptions);
        if (o.length === undefined || o.sampleRate === undefined) throw new TypeError("Failed to construct 'OfflineAudioContext': length and sampleRate are required.");
        channels = o.numberOfChannels === undefined ? 1 : toULong(o.numberOfChannels);
        length = toULong(o.length);
        rate = float(o.sampleRate);
      } else {
        need(3, arguments, "'OfflineAudioContext'");
        channels = toULong(arguments[0]);
        length = toULong(arguments[1]);
        rate = float(arguments[2]);
      }
      checkShape(channels, length, rate);
      super(TOKEN);
      const c = initContext(this, rate, true, channels);
      c.length = length;
      c.started = false;
      c.suspends = new Map();
    }
    get length() { return slot(this, 'context').length; }
    startRendering() {
      return promised(() => {
        const c = slot(this, 'context');
        if (!c.offline) throw new TypeError('Illegal invocation');
        if (c.started) return rejected('InvalidStateError', "Failed to execute 'startRendering' on 'OfflineAudioContext': cannot call startRendering more than once.");
        c.started = true;
        c.buffer = makeBuffer(c.destination.channelCount, c.length, c.rate);
        c.rendered = slot(c.buffer, 'buffer').data;
        return new Promise(resolve => {
          c.resolve = resolve;
          task(() => { changeState(c, 'running'); render(c); });
        });
      });
    }
    suspend(suspendTime) {
      return promised(() => {
        const c = slot(this, 'context');
        if (!c.offline) throw new TypeError('Illegal invocation');
        need(1, arguments, "'suspend' on 'OfflineAudioContext'");
        const t = double(suspendTime), frame = Math.ceil(t * c.rate / Q - 1e-7) * Q;
        if (t < 0 || frame >= c.length || frame < c.frame || (c.state === 'running' && frame === c.frame) || c.state === 'closed' || c.suspends.has(frame))
          return rejected('InvalidStateError', "Failed to execute 'suspend' on 'OfflineAudioContext': cannot schedule a suspend at that time.");
        return new Promise(resolve => c.suspends.set(frame, resolve));
      });
    }
    resume() {
      return promised(() => {
        const c = slot(this, 'context');
        if (!c.offline) throw new TypeError('Illegal invocation');
        if (!c.started || c.state === 'closed') return rejected('InvalidStateError', 'Cannot resume an offline context that is not rendering.');
        if (c.state === 'suspended') {
          changeState(c, 'running');
          task(() => render(c));
        }
        return new Promise(resolve => task(() => resolve()));
      });
    }
  }
  Object.defineProperty(OfflineAudioContext, 'length', { value: 1, configurable: true });
  onHandlers(OfflineAudioContext.prototype, ['complete']);
  tag(OfflineAudioContext, 'OfflineAudioContext');
  K.audioInterfaces = ['AudioBuffer', 'AudioParam', 'AudioListener', 'AudioNode', 'AudioDestinationNode', 'GainNode', 'ChannelMergerNode',
    'ChannelSplitterNode', 'DelayNode', 'BiquadFilterNode', 'PannerNode', 'ConvolverNode', 'AudioScheduledSourceNode', 'AudioBufferSourceNode', 'ConstantSourceNode', 'PeriodicWave', 'OscillatorNode', 'BaseAudioContext', 'AudioContext', 'OfflineAudioCompletionEvent', 'OfflineAudioContext'];
})();
