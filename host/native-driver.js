// One Browser per CDP connection. The native event loop calls dispatch only
// after the previous message's immediate replies and microtasks have run.
const clients = new Map();
class ImageReply {
  constructor(page) { this.page = page; }
  get data() {
    const data = bridge(15, this.page);
    Object.defineProperty(this, 'data', {value:data});
    return data;
  }
}
// Internal calls (e.g. document.title) can still read the remote object.
class StringReply {
  constructor(page) { this.page = page; }
  get result() {
    const result = {type:'string', value:bridge(15, this.page)};
    Object.defineProperty(this, 'result', {value:result});
    return result;
  }
}
function openClient(id, text) {
  const browser = new Browser({program:'', assets:'', send: msg => bridge(3, id, msg)});
  const send = browser.send.bind(browser);
  browser.send = message => {
    if (browser.isWrapped(message.sessionId)) {
      // The native fast replies normally stream straight to the socket.
      // Materialize their payload before JSON encoding an embedded reply.
      if (message.result instanceof ImageReply) message.result = {data:message.result.data};
      if (message.result instanceof StringReply) message.result = {result:message.result.result};
      message = browser.wrapMessage(message);
    }
    if (message.result instanceof ImageReply || message.result instanceof StringReply) {
      const {result, ...header} = message;
      bridge(14, result.page, id + JSON.stringify(header));
    } else if (bridge(3, id, message) === -9) send(message);
  };
  browser.writeBatch = msg => bridge(44, id, msg);
  browser.writeFastCacheNet = (sid, reqId, ldr, doc, url, reqh, type, fid, rp, ts, now, proto, sec, blen, enc) =>
    bridge(44, id, sid, reqId, ldr, doc, url, reqh, type, fid, rp, ts, now, proto, sec, blen, enc);
  browser.writeFastReqSent = (sid, reqId, ldr, doc, url, reqh, ts, wt, initType, type, fid) =>
    bridge(48, id, sid, reqId, ldr, doc, url, reqh, ts, wt, initType, type, fid);
  browser.writeFastLiveNet = (sid, reqId, ldr, url, reqh, list, type, fid, st, mime, cs, flags, connId, hdrBytes, started, endMs, ts, now, blen, bodyBytes) =>
    bridge(47, id, sid, reqId, ldr, url, reqh, list, type, fid, st, mime, cs, flags, connId, hdrBytes, started, endMs, ts, now, blen, bodyBytes) >= 0;
  browser.onclose = () => bridge(4, id);
  clients.set(id, browser);
  if (text) browser.openStartupPage();
}
let held = null; // bytes that last until the next event
globalThis.dispatch = (kind, id, text, raw) => {
  if (held) { held.gone = true; held = null; }
  switch (kind) {
    case 1: openClient(id, text); break;
    case 2: clients.get(id)?.receive(text); break;
    case 3: clients.get(id)?.close(); clients.delete(id); break;
    case 4: engines.get(id)?.data(text); break;
    case 21: {
      const bytes = eventBytes(raw);
      try { engines.get(id)?.data(text, bytes); } finally { bytes.gone = true; }
      break;
    }
    case 8: engines.get(id)?.data({id:Number(text), result:new ImageReply(id)}); break;
    case 16: engines.get(id)?.data({id:Number(text), result:new StringReply(id)}); break;
    case 5: engines.get(id)?.exit(); engines.delete(id); break;
    case 6: case 7: case 14: case 15: case 17: case 19: case 20: fetched(kind, id, text); break;
    case 18: slowCryptoDone(id, text); break;
    case 22: slowCryptoDone(id, {bytes:held = new EventBytes(raw)}); break;
    case 9: case 10: case 11: case 12: case 13: channels.get(id)?.dispatch(kind, text); break;
  }
};
