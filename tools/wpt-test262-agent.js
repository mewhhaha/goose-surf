// Loaded by importScripts in the test coordinator and as the entry point
// of each dedicated agent. All blocking operations stay off Window.
(() => {
  if (!crossOriginIsolated) throw new Error('Test262 agents require cross-origin isolation');
  const url = '/resources/surf-agent.js';
  const clock = new Int32Array(new SharedArrayBuffer(4));
  const agent = {
    sleep(ms) { Atomics.wait(clock, 0, 0, ms); },
    monotonicNow() { return performance.now(); },
  };
  self.$262 = {agent, global:self};

  // A message listener on the coordinator cannot run during getReport
  // polling. Serialize producers and publish only complete UTF-16 records.
  const LOCK = 0, READ = 1, WRITE = 2, ERROR = 3, DATA = 4, capacity = 4096;
  const slot = i => DATA + i % capacity;
  if (location.pathname === url) {
    self.onmessage = ({data:{script, queue, state}}) => {
      const broadcasts = [];
      let receive;
      function deliver() {
        if (!receive || !broadcasts.length) return;
        const callback = receive;
        receive = undefined;
        const {sab, id} = broadcasts.shift();
        callback(sab, id);
      }
      function acknowledge(value) {
        Atomics.store(state, 0, value);
        Atomics.notify(state, 0);
      }
      const fail = () => {
        Atomics.store(queue, ERROR, 1);
        acknowledge(-1);
      };
      addEventListener('error', fail);
      addEventListener('unhandledrejection', fail);
      self.onmessage = ({data}) => {
        broadcasts.push(data);
        acknowledge(data.sequence);
        deliver();
      };
      agent.receiveBroadcast = callback => {
        receive = callback;
        deliver();
      };
      agent.report = value => {
        const text = String(value);
        while (Atomics.compareExchange(queue, LOCK, 0, 1)) Atomics.wait(queue, LOCK, 1);
        try {
          let end = Atomics.load(queue, WRITE);
          if (end - Atomics.load(queue, READ) + text.length + 1 > capacity)
            throw new RangeError('Test262 report queue full');
          queue[slot(end++)] = text.length;
          for (let i = 0; i < text.length; i++) queue[slot(end++)] = text.charCodeAt(i);
          Atomics.store(queue, WRITE, end);
        } finally {
          Atomics.store(queue, LOCK, 0);
          Atomics.notify(queue, LOCK, 1);
        }
      };
      agent.leaving = () => {
        acknowledge(-1);
        close();
      };
      (0, eval)(script);
    };
    return;
  }

  // Relay doneprintHandle.js signals to the pinned iframe reporter unchanged.
  self.print = output => {
    if (output === 'Test262:AsyncTestComplete' ||
        typeof output === 'string' && output.startsWith('Test262:AsyncTestFailure:'))
      postMessage({output});
  };
  addEventListener('unhandledrejection', event => { throw event.reason; });
  const queue = new Int32Array(new SharedArrayBuffer((DATA + capacity) * 4));
  const workers = [];
  let sequence = 0;
  function check() {
    if (Atomics.load(queue, ERROR)) throw new Error('Test262 agent failed');
  }
  agent.start = script => {
    const state = new Int32Array(new SharedArrayBuffer(4));
    const worker = new Worker(url);
    workers.push({worker, state});
    worker.onerror = event => { throw new Error(event.message || 'Test262 agent failed'); };
    worker.postMessage({script, queue, state});
  };
  agent.broadcast = (sab, id) => {
    if (!(sab instanceof SharedArrayBuffer)) throw new TypeError('Expected SharedArrayBuffer');
    const message = {sab, id:id | 0, sequence:++sequence};
    for (const {worker, state} of workers) {
      if (Atomics.load(state, 0) >= 0) worker.postMessage(message);
    }
    for (const {state} of workers) {
      let seen;
      while ((seen = Atomics.load(state, 0)) >= 0 && seen !== sequence) Atomics.wait(state, 0, seen);
    }
    check();
  };
  agent.getReport = () => {
    check();
    let start = Atomics.load(queue, READ);
    if (start === Atomics.load(queue, WRITE)) return null;
    const length = queue[slot(start++)];
    let text = '';
    for (let i = 0; i < length; i++) text += String.fromCharCode(queue[slot(start++)]);
    Atomics.store(queue, READ, start);
    return text;
  };
  // atomicsHelper.js copies the unbound global timer onto this object.
  Object.defineProperty(agent, 'setTimeout', {
    configurable:true,
    set(timer) {
      Object.defineProperty(agent, 'setTimeout', {value:timer.bind(self), writable:true, configurable:true});
    },
  });
})();
