// The worker of workers.html, for all three kinds.
function spin(ms) { const end = performance.now() + ms; let n = 0; while (performance.now() < end) n++; return n; }
function dedicatedWork(ms) { return spin(ms); }
function sharedWork(ms) { return spin(ms); }
function serviceWork(ms) { return spin(ms); }
function hear(e, to, work) { to.postMessage(e.data.spin ? work(e.data.spin) : e.data); }
if (self.DedicatedWorkerGlobalScope) onmessage = e => hear(e, self, dedicatedWork);
else if (self.SharedWorkerGlobalScope) onconnect = c => { const [port] = c.ports; port.onmessage = e => hear(e, port, sharedWork); };
else onmessage = e => hear(e, e.source, serviceWork);
