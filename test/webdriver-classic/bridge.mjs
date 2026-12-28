// One trusted fixture origin, one Classic session at a time. Never loaded by ks-serve.
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';

const defaults = { script: 30000, pageLoad: 300000, implicit: 0 };
const supported = {
  browserName: 'goose-surf', platformName: process.platform, pageLoadStrategy: 'normal',
  acceptInsecureCerts: false, setWindowRect: false,
};

class CommandError extends Error {
  constructor(status, error, message) {
    super(message);
    this.status = status;
    this.value = { error, message, stacktrace: '' };
  }
}

function requireArgument(ok, message) {
  if (!ok) throw new CommandError(400, 'invalid argument', message);
}

function object(value) {
  requireArgument(value && typeof value === 'object' && !Array.isArray(value), 'Expected a JSON object');
  return value;
}

function timeouts(current, changes) {
  const result = { ...current };
  for (const [key, value] of Object.entries(object(changes))) {
    if (!Object.hasOwn(defaults, key)) continue;
    requireArgument(value === null || (Number.isSafeInteger(value) && value >= 0), 'Invalid ' + key);
    result[key] = value;
  }
  return result;
}

function negotiate({ capabilities }) {
  const { alwaysMatch = {}, firstMatch = [{}] } = object(capabilities);
  object(alwaysMatch);
  requireArgument(Array.isArray(firstMatch) && firstMatch.length, 'Expected nonempty firstMatch');
  let selected;
  for (const candidate of firstMatch) {
    for (const key of Object.keys(object(candidate))) {
      requireArgument(!Object.hasOwn(alwaysMatch, key), 'Duplicate capability ' + key);
    }
    let matches = true, limits = defaults;
    for (const [key, value] of Object.entries({ ...alwaysMatch, ...candidate })) {
      if (value === null) continue;
      if (key === 'timeouts') {
        limits = timeouts(defaults, value);
        continue;
      }
      if (key === 'pageLoadStrategy') {
        requireArgument(['none', 'eager', 'normal'].includes(value), 'Invalid pageLoadStrategy');
      }
      requireArgument(Object.hasOwn(supported, key) && typeof value === typeof supported[key],
        'Unsupported or malformed capability ' + key);
      if (value !== supported[key]) matches = false;
    }
    if (matches) selected ??= { ...supported, timeouts: limits };
  }
  if (!selected) throw new CommandError(500, 'session not created', 'No matching capabilities');
  return selected;
}

function allowed(url, origin) {
  if (url === 'about:blank') return true;
  if (typeof url !== 'string' || !URL.canParse(url)) return false;
  const target = new URL(url);
  return ['http:', 'https:'].includes(target.protocol) && target.origin === origin &&
    !target.username && !target.password;
}

async function newSession(browser, origin, caps) {
  let context;
  try {
    context = await browser.newContext();
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    // Inspect each hop, including redirects. Node lacks the native origin filter.
    cdp.on('Fetch.requestPaused', async ({ requestId, request }) => {
      try {
        if (allowed(request.url, origin)) await cdp.send('Fetch.continueRequest', { requestId });
        else await cdp.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
      } catch {
        // A stopped navigation or closing context can discard the paused request.
      }
    });
    await cdp.send('Fetch.enable');
    return { sessionId: randomUUID(), context, page, cdp, limits: caps.timeouts };
  } catch (error) {
    await context?.close();
    throw new CommandError(500, 'session not created', error.message);
  }
}

async function command(session, method, name, body, origin) {
  const { page, cdp, limits } = session;
  if (name === 'timeouts') {
    if (method === 'GET') return limits;
    session.limits = timeouts(limits, body);
    return null;
  }
  if (page.isClosed()) throw new CommandError(404, 'no such window', 'The tab is closed');
  if (name === 'title') return page.title();
  if (method === 'GET') {
    const { frameTree: { frame } } = await cdp.send('Page.getFrameTree');
    return frame.url + (frame.urlFragment ?? '');
  }
  if (name === 'url') requireArgument(allowed(body.url, origin), 'Expected the fixture URL or about:blank');

  // Playwright uses zero for unlimited. Classic uses null, and zero expires immediately.
  if (limits.pageLoad === 0) throw new CommandError(500, 'timeout', 'Page load timeout is zero');
  // Longer delays overflow Node timers to 1 ms. The smoke itself has a 15 s client deadline.
  const options = { waitUntil: 'load', timeout: Math.min(limits.pageLoad ?? 0, 2 ** 31 - 1) };
  try {
    switch (name) {
      case 'url': await page.goto(body.url, options); break;
      case 'back': await page.goBack(options); break;
      case 'forward': await page.goForward(options); break;
      case 'refresh': await page.reload(options); break;
    }
    return null;
  } catch (error) {
    if (error.name !== 'TimeoutError') throw error;
    await cdp.send('Page.stopLoading');
    throw new CommandError(500, 'timeout', 'Page load deadline exceeded');
  }
}

async function parameters(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    requireArgument(size <= 65536, 'Request exceeds 64 KiB');
    chunks.push(chunk);
  }
  try {
    return object(JSON.parse(Buffer.concat(chunks).toString()));
  } catch {
    throw new CommandError(400, 'invalid argument', 'Expected a JSON object');
  }
}

const methods = {
  status: ['GET'], session: ['POST'], delete: ['DELETE'], timeouts: ['GET', 'POST'],
  url: ['GET', 'POST'], title: ['GET'], back: ['POST'], forward: ['POST'], refresh: ['POST'],
};

export async function startClassic(browser, origin) {
  requireArgument(/^https?:\/\/127\.0\.0\.1(:\d+)?$/.test(origin) && new URL(origin).origin === origin,
    'Expected a loopback fixture origin');
  let session;
  async function dispose() {
    await session?.context.close();
    session = undefined;
  }

  async function dispatch(request) {
    const { method, headers } = request;
    requireArgument(headers.origin === undefined && headers.host === '127.0.0.1:' + server.address().port,
      'Local test clients only');
    const path = request.url.split('?')[0];
    const match = /^\/session\/([^/]+)(?:\/(timeouts|url|title|back|forward|refresh))?$/.exec(path);
    let name;
    if (path === '/status') name = 'status';
    else if (path === '/session') name = 'session';
    else if (match) name = match[2] ?? 'delete';
    else throw new CommandError(404, 'unknown command', 'No matching path');
    if (!methods[name].includes(method)) throw new CommandError(405, 'unknown method', 'Wrong HTTP method');
    if (match && match[1] !== session?.sessionId) {
      throw new CommandError(404, 'invalid session id', 'No active session with this ID');
    }
    let body;
    if (method === 'POST') body = await parameters(request);
    if (name === 'status') return { ready: !session, message: 'Local Classic navigation smoke' };
    if (name === 'session') {
      if (session) throw new CommandError(500, 'session not created', 'Session already active');
      const caps = negotiate(body);
      session = await newSession(browser, origin, caps);
      return { sessionId: session.sessionId, capabilities: caps };
    }
    if (name === 'delete') {
      await dispose();
      return null;
    }
    return command(session, method, name, body, origin);
  }

  // Serialize session creation, navigation and deletion across HTTP connections.
  let pending = Promise.resolve();
  const server = createServer((request, response) => {
    pending = pending.then(async () => {
      if (response.destroyed) return;
      let status = 200, value;
      try {
        value = await dispatch(request);
      } catch (error) {
        if (!(error instanceof CommandError)) error = new CommandError(500, 'unknown error', error.message);
        status = error.status;
        value = error.value;
      }
      response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-cache' });
      response.end(JSON.stringify({ value }));
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    server,
    async close() {
      const closed = new Promise(resolve => server.close(resolve));
      server.closeAllConnections();
      await dispose(); // Unblock a pending unlimited navigation.
      await pending;
      await dispose(); // Creation may have been in flight.
      await closed;
    },
  };
}
