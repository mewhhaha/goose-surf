// Loaded by importScripts in the test coordinator and as the entry point
// of each dedicated agent. All blocking operations stay off Window.
(() => {
  if (!crossOriginIsolated) throw new Error('Test262 agents require cross-origin isolation');
  // Snapshot intrinsics before test code can mutate globals or prototypes.
  const {defineProperty, getOwnPropertyDescriptor} = Object;
  const {call, bind} = Function.prototype;
  const {push, shift} = Array.prototype;
  const {fromCharCode} = String;
  const {charCodeAt, startsWith} = String.prototype;
  const {load, store, wait, notify, compareExchange} = Atomics;
  const SAB = SharedArrayBuffer;
  const sabByteLength = getOwnPropertyDescriptor(SAB.prototype, 'byteLength').get;
  const I32 = Int32Array;
  const Str = String;
  const Err = Error;
  const RangeErr = RangeError;
  const TypeErr = TypeError;
  const WorkerCtor = Worker;
  const perf = performance;
  const perfNow = perf.now;
  const post = call.call(bind, self.postMessage, self);
  const closeSelf = typeof self.close === 'function' ? call.call(bind, self.close, self) : () => self.close();
  const isSAB = value => {
    try { call.call(sabByteLength, value); return true; } catch { return false; }
  };

  const url = '/resources/surf-agent.js';
  const clock = new I32(new SAB(4));
  const agent = {
    sleep(ms) { wait(clock, 0, 0, ms); },
    monotonicNow() { return call.call(perfNow, perf); },
  };
  self.$262 = {agent, global:self};

  // A message listener on the coordinator cannot run during getReport
  // polling. Serialize producers and publish only complete UTF-16 records.
  const LOCK = 0, READ = 1, WRITE = 2, ERROR = 3, DATA = 4, capacity = 4096;
  const slot = i => DATA + (i & (capacity - 1));
  if (location.pathname === url) {
    self.onmessage = ({data:{script, queue, state}}) => {
      const broadcasts = [];
      let receive;
      let closed = false;
      function deliver() {
        if (closed || !receive || !broadcasts.length) return;
        const callback = receive;
        receive = undefined;
        const {sab, id} = call.call(shift, broadcasts);
        callback(sab, id);
      }
      function acknowledge(value) {
        store(state, 0, value);
        notify(state, 0);
      }
      const fail = () => {
        closed = true;
        store(queue, ERROR, 1);
        acknowledge(-1);
        closeSelf();
      };
      addEventListener('error', fail);
      addEventListener('unhandledrejection', fail);
      self.onmessage = ({data}) => {
        if (closed) return;
        call.call(push, broadcasts, data);
        acknowledge(data.sequence);
        deliver();
      };
      agent.receiveBroadcast = callback => {
        receive = callback;
        deliver();
      };
      agent.report = value => {
        const text = Str(value);
        while (compareExchange(queue, LOCK, 0, 1)) wait(queue, LOCK, 1);
        try {
          let end = load(queue, WRITE);
          if (((end - load(queue, READ)) >>> 0) + text.length + 1 > capacity)
            throw new RangeErr('Test262 report queue full');
          queue[slot(end++)] = text.length;
          for (let i = 0; i < text.length; i++) queue[slot(end++)] = call.call(charCodeAt, text, i);
          store(queue, WRITE, end);
        } finally {
          store(queue, LOCK, 0);
          notify(queue, LOCK, 1);
        }
      };
      agent.leaving = () => {
        if (closed) return;
        closed = true;
        acknowledge(-1);
        closeSelf();
      };
      (0, eval)(script);
    };
    return;
  }

  // Relay doneprintHandle.js signals to the pinned iframe reporter unchanged.
  self.print = output => {
    if (output === 'Test262:AsyncTestComplete' ||
        typeof output === 'string' && call.call(startsWith, output, 'Test262:AsyncTestFailure:'))
      post({output});
  };
  addEventListener('unhandledrejection', event => { throw event.reason; });
  const queue = new I32(new SAB((DATA + capacity) * 4));
  const workers = [];
  let sequence = 0;
  function check() {
    if (load(queue, ERROR)) throw new Err('Test262 agent failed');
  }
  agent.start = script => {
    const state = new I32(new SAB(4));
    const worker = new WorkerCtor(url);
    call.call(push, workers, {worker, state});
    worker.onerror = event => {
      store(queue, ERROR, 1);
      store(state, 0, -1);
      notify(state, 0);
      throw new Err(event.message || 'Test262 agent failed');
    };
    worker.postMessage({script, queue, state});
  };
  agent.broadcast = (sab, id) => {
    if (!isSAB(sab)) throw new TypeErr('Expected SharedArrayBuffer');
    const message = {sab, id:id | 0, sequence:++sequence};
    for (let i = 0; i < workers.length; i++) {
      const {worker, state} = workers[i];
      if (load(state, 0) >= 0) worker.postMessage(message);
    }
    for (let i = 0; i < workers.length; i++) {
      const {state} = workers[i];
      let seen;
      while ((seen = load(state, 0)) >= 0 && seen !== sequence) wait(state, 0, seen);
    }
    check();
  };
  agent.getReport = () => {
    check();
    let start = load(queue, READ);
    if (start === load(queue, WRITE)) return null;
    const length = queue[slot(start++)];
    let text = '';
    for (let i = 0; i < length; i++) text += fromCharCode(queue[slot(start++)]);
    store(queue, READ, start);
    return text;
  };
  // atomicsHelper.js copies the unbound global timer onto this object.
  defineProperty(agent, 'setTimeout', {
    __proto__:null,
    configurable:true,
    set(timer) {
      defineProperty(agent, 'setTimeout', {
        __proto__:null,
        value:typeof timer === 'function' ? call.call(bind, timer, self) : timer,
        writable:true,
        enumerable:true,
        configurable:true,
      });
    },
  });
})();
