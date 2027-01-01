// Standalone JavaScript-shell execution using a dedicated document-less engine.
// Preserves the host network stack and loading policy (#95) on both Node and native hosts.
import { Engine, sendAnswer } from './engine.mjs';
import { PageNetwork } from './network.mjs';
import { Emulation } from './emulation.mjs';
import { answer } from './encoding.mjs';
import { newId } from './common.mjs';
import { site } from './cookies.mjs';
import { USER_AGENT } from './page.mjs';

const HTTP_SCHEME = /^https?:$/i;
const ALLOWED_SYNC_ASKS = new Set(['intl', 'domain']);

const checkHttpUrl = (raw, label) => {
  if (typeof raw !== 'string' || !raw) throw new Error(`Invalid ${label} URL`);
  let parsed;
  try { parsed = new URL(raw); } catch { throw new Error(`Invalid ${label} URL: ${raw}`); }
  if (!HTTP_SCHEME.test(parsed.protocol)) {
    throw new Error(`Unsupported ${label} URL scheme: ${parsed.protocol}`);
  }
  return parsed;
};

const checkSameOriginUrl = (raw, base, label) => {
  if (typeof raw !== 'string' || !raw) throw new Error(`Invalid ${label} URL`);
  if (raw.includes('\\')) throw new Error(`Invalid ${label} URL: ${raw}`);
  let resolved;
  try { resolved = base ? new URL(raw, base) : new URL(raw); } catch { throw new Error(`Invalid ${label} URL: ${raw}`); }
  if (!HTTP_SCHEME.test(resolved.protocol)) {
    throw new Error(`Unsupported ${label} URL scheme: ${resolved.protocol}`);
  }
  if (base && resolved.origin !== base.origin) {
    throw new Error(`Cross-origin ${label} URL disallowed: ${resolved.origin}`);
  }
  return resolved;
};

export const runJsShell = (browser, context, params = {}) => new Promise((resolve, reject) => {
  let testParsed, harnessParsed, scriptUrls, timeoutMs;
  try {
    testParsed = checkHttpUrl(params.url, 'test');
    harnessParsed = params.harnessUrl !== undefined && params.harnessUrl !== null
      ? checkSameOriginUrl(params.harnessUrl, testParsed, 'harness')
      : new URL('/resources/testharness.js', testParsed.href);
    const rawScripts = params.scripts ?? [];
    if (!Array.isArray(rawScripts)) throw new Error('scripts must be an array');
    scriptUrls = rawScripts.map((entry, i) =>
      checkSameOriginUrl(entry, testParsed, `script[${i}]`).href);
    timeoutMs = params.timeoutMs === undefined ? 31000 : Number(params.timeoutMs);
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 600000) {
      throw new Error('timeoutMs must be a positive number <= 600000');
    }
  } catch (e) {
    reject(e);
    return;
  }

  const metaTitle = typeof params.metaTitle === 'string' && params.metaTitle ? params.metaTitle : null;
  const testUrl = testParsed.href;
  const harnessUrl = harnessParsed.href;
  const origin = testParsed.origin;
  const shellId = newId();
  const streams = new Map();
  let closed = false;
  let settled = false;
  let timer = null;
  let waitTimer = null;
  let engine = null;

  const shellPage = {
    id: shellId,
    browser,
    context,
    userAgent: USER_AGENT,
    emulation: new Emulation({ context }),
    singleNetSession() { return null; },
    _netState: '',
    emit() {},
    resourceError() {},
  };
  const network = new PageNetwork(shellPage);
  const shellFrame = {
    id: shellId,
    loaderId: newId(),
    page: shellPage,
    url: testUrl,
    site: testParsed.protocol + site(testUrl),
    origin,
    originKey: origin,
    opaque: false,
    main: true,
    parent: null,
    base: 1,
    charset: 'UTF-8',
    referrerPolicy: 'strict-origin-when-cross-origin',
    sandbox: null,
    serviceWorker: false,
    controller: null,
    flags: 0,
    allows: null,
    engine: null,
    _activeFetches: 0,
    _loaded: true,
    _navigation: 0,
    networkChanged() {},
    console() {},
    repeatsAncestor() { return false; },
  };

  const cleanup = () => {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    clearTimeout(waitTimer);
    timer = null;
    waitTimer = null;
    for (const entry of streams.values()) entry.control.abort();
    streams.clear();
    network.cancel(shellFrame);
    if (engine) {
      engine.kill();
      context.releaseURLs(engine);
      engine = null;
    }
    browser.unregisterJsShell(cleanup);
  };

  const done = result => {
    if (settled) return;
    settled = true;
    cleanup();
    resolve(result);
  };

  browser.registerJsShell(cleanup);

  timer = setTimeout(() => {
    done({
      timedOut: true,
      reason: 'timeout',
      identity: null,
      harness: null,
      assertions: [],
      executedScripts: [],
      uncaughtErrors: [],
    });
  }, timeoutMs);

  const loadText = async targetUrl => {
    const control = new AbortController();
    const id = 'script:' + targetUrl;
    streams.set(id, { control });
    try {
      const r = await network.load(shellFrame, {
        kind: 'module',
        url: targetUrl,
        mode: 'same-origin',
        credentials: 'omit',
        control,
      });
      if (closed) return { aborted: true };
      if (r.error || r.status < 200 || r.status >= 300) {
        r.bytes?.dropInitialRaw?.();
        return { error: r.error || `HTTP ${r.status}` };
      }
      if (r.url) {
        try {
          if (new URL(r.url).origin !== origin) {
            r.bytes?.dropInitialRaw?.();
            return { error: 'net::ERR_BLOCKED_BY_CLIENT' };
          }
        } catch {
          r.bytes?.dropInitialRaw?.();
          return { error: 'net::ERR_BLOCKED_BY_CLIENT' };
        }
      }
      const text = network.text(shellFrame, r, 'module');
      r.bytes?.dropInitialRaw?.();
      return { text };
    } finally {
      streams.delete(id);
    }
  };

  (async () => {
    const harnessRes = await loadText(harnessUrl);
    if (settled || harnessRes.aborted) return;
    if (harnessRes.error) {
      done({
        setupError: `script-load:${harnessUrl}:${harnessRes.error}`,
        identity: null,
        harness: null,
        assertions: [],
        executedScripts: [],
        uncaughtErrors: [],
      });
      return;
    }

    const loadedScripts = [];
    for (const scriptUrl of scriptUrls) {
      const res = await loadText(scriptUrl);
      if (settled || res.aborted) return;
      if (res.error) {
        done({
          setupError: `script-load:${scriptUrl}:${res.error}`,
          identity: null,
          harness: null,
          assertions: [],
          executedScripts: [],
          uncaughtErrors: [],
        });
        return;
      }
      loadedScripts.push({ url: scriptUrl, text: res.text });
    }

    const testRes = await loadText(testUrl);
    if (settled || testRes.aborted) return;
    if (testRes.error) {
      done({
        setupError: `script-load:${testUrl}:${testRes.error}`,
        identity: null,
        harness: null,
        assertions: [],
        executedScripts: [],
        uncaughtErrors: [],
      });
      return;
    }

    engine = new Engine(browser.program, browser.assets);
    shellFrame.engine = engine;
    engine.onexit = () => {
      if (!settled) {
        done({
          crashed: true,
          reason: 'engine-crashed',
          identity: null,
          harness: null,
          assertions: [],
          executedScripts: [],
          uncaughtErrors: [],
        });
      }
    };
    engine.onevent = m => {
      if (closed) return;
      if (m.post === 'jsshellDone') {
        done(m.data);
        return;
      }
      if (m.post === 'fetch') {
        const data = m.data;
        const tell = r => { if (!closed) engine?.fetched(data.id, r); };
        if (data.kind !== 'module' || typeof data.url !== 'string') {
          tell({ error: 'net::ERR_BLOCKED_BY_CLIENT' });
          return;
        }
        let target;
        try { target = checkSameOriginUrl(data.url, testParsed, 'module'); } catch {
          tell({ error: 'net::ERR_BLOCKED_BY_CLIENT' });
          return;
        }
        const req = {
          ...data,
          url: target.href,
          mode: 'same-origin',
          credentials: 'omit',
          policy: data.policy || shellFrame.referrerPolicy,
        };
        network.loadForPage(shellFrame, req, {
          allowCachedBody: true,
          sourceSite: testUrl,
          asker: origin,
          control: c => streams.set(data.id, { control: c, keepalive: !!data.keepalive }),
          part: tell,
        }).then(r => {
          streams.delete(data.id);
          tell(r);
        }, () => {
          streams.delete(data.id);
          tell({ error: 'net::ERR_FAILED' });
        });
        return;
      }
      if (m.post === 'cancel') {
        streams.get(m.data.id)?.control.abort();
        return;
      }
      if (m.post === 'ask') {
        if (!closed) sendAnswer(engine, m.data.id, { error: 'net::ERR_FAILED' });
        return;
      }
      if (m.dialog === 'sync') {
        const o = JSON.parse(m.message);
        if (o.what === 'atomicsWait') {
          if (o.timeout === null) return;
          const sleep = remaining => {
            const delay = Math.min(remaining, 2 ** 31 - 1);
            waitTimer = setTimeout(() => {
              if (closed) return;
              if (remaining > delay) return sleep(remaining - delay);
              waitTimer = null;
              engine?.answerDialog(true, JSON.stringify('timed-out'));
            }, delay);
          };
          sleep(Math.max(0, Math.ceil(Number(o.timeout) || 0)));
          return;
        }
        if (!ALLOWED_SYNC_ASKS.has(o.what)) {
          engine?.answerDialog(true, JSON.stringify({ error: 'net::ERR_FAILED' }));
          return;
        }
        if (!o.policy) o.policy = shellFrame.referrerPolicy;
        Promise.resolve(answer(network, shellFrame, o, undefined, origin)).then(r => {
          if (!closed) engine?.answerDialog(true, JSON.stringify(r));
        }, () => {
          if (!closed) engine?.answerDialog(true, JSON.stringify({ error: 'net::ERR_FAILED' }));
        });
        return;
      }
      if (m.dialog) engine.answerDialog(false, '');
    };

    engine.commit({
      url: testUrl,
      html: '',
      ctx: 1,
      opts: { jsshell: true, origin, userAgent: USER_AGENT },
      metrics: {},
      media: {},
      fontFamilies: [],
      bindings: [],
      scripts: [],
      worldScripts: [],
    });
    engine.fetched(-1, {
      jsshellRun: {
        url: testUrl,
        harness: { url: harnessUrl, text: harnessRes.text },
        scripts: loadedScripts,
        test: { url: testUrl, text: testRes.text },
        metaTitle,
      },
    });
  })().catch(e => {
    if (!settled) {
      settled = true;
      cleanup();
      reject(e);
    }
  });
});
