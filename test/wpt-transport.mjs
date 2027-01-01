// What a test of web-platform-tests really ran on, next to its result: the protocol
// that its document came by, the workers that started, and its sockets. The runner
// asks for a URL, and only the browser's own events tell what came of it.
// tools/wpt-shards.py compares this with what the manifest says.
const LIMIT = 32;
const bare = url => new URL(url).href.replace(/#.*$/, '');
// The others can hold a whole script.
const named = url => /^https?:/.test(url) ? url : url.slice(0, url.indexOf(':') + 1);
// Chromium tells of a socket before it refuses an address such as ws://a%20b/.
const originOf = url => URL.parse(url)?.origin ?? url;
const FILTER = ['shared_worker', 'service_worker'].map(type => ({ type }));

// Only a session of the browser itself that asks for them by name hears of these
// workers. Puppeteer has no object for such a session, so the answer gets lost,
// but it tells of each worker, with a session that has no known parent.
const listening = new WeakSet();
async function listen(connection) {
  if (listening.has(connection)) return;
  listening.add(connection);
  const { sessionId } = await connection.send('Target.attachToBrowserTarget');
  connection._rawSend({ create: (method, timeout, send) => send(0x7fffffff) }, 'Target.setAutoAttach',
    { autoAttach: true, waitForDebuggerOnStart: false, flatten: true, filter: FILTER }, sessionId);
}

// Returns a function that ends it and gives { document, workers, sockets }.
export async function observeTransport(page, url) {
  const client = page._client(), connection = client.connection();
  await listen(connection);
  const workers = new Map(), sockets = new Map(), opened = new Map();
  let document = null;
  const add = (map, ...row) => { if (map.size < LIMIT) map.set(row.join(' '), row); };
  const listeners = [
    [client, 'Network.responseReceived', ({ type, response }) => {
      if (type !== 'Document' || document || bare(response.url) !== bare(url)) return;
      document = { origin: new URL(response.url).origin, protocol: response.protocol };
    }],
    [client, 'Network.webSocketCreated', ({ requestId, url }) => opened.set(requestId, originOf(url))],
    // HTTP/2 answers with 200 where HTTP/1.1 switches protocols with 101. A socket of
    // the page before, which the runner used this one for, can still be on its way.
    [client, 'Network.webSocketHandshakeResponseReceived', ({ requestId, response }) => {
      if (opened.has(requestId)) add(sockets, opened.get(requestId), response.status);
    }],
    [page, 'workercreated', worker => add(workers, 'worker', named(worker.url()))],
    [connection, 'sessionattached', session => {
      if (session.parentSession()) return;
      session.send('Target.getTargetInfo').then(({ targetInfo }) => add(workers, targetInfo.type, named(targetInfo.url))).catch(() => {});
      session.detach().catch(() => {});
    }],
  ];
  for (const [source, event, tell] of listeners) source.on(event, tell);
  return () => {
    for (const [source, event, tell] of listeners) source.off(event, tell);
    return { document, workers: [...workers.values()], sockets: [...sockets.values()] };
  };
}
