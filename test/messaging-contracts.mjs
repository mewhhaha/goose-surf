import assert from 'node:assert/strict';

export async function messageOwnership({page}, base) {
  await page.goto(base + '/two');
  const result = await page.evaluate(async () => {
    const url = URL.createObjectURL(new Blob([`
      onmessage = ({data}) => {
        postMessage(data, [data.buffer]);
        postMessage(data.buffer.byteLength);
      };
    `], {type:'text/javascript'}));
    const worker = new Worker(url);
    const {port1, port2} = new MessageChannel();
    const receive = target => new Promise((resolve, reject) => {
      target.onmessage = e => resolve(e.data);
      target.onmessageerror = () => reject(new Error('messageerror'));
    });
    const traces = [];
    try {
      for (const route of ['page', 'port', 'worker']) {
        let reads = 0;
        const extra = new Error('extra');
        Object.defineProperty(extra, 'cause', {get() { ++reads; return 'computed'; }});
        const buffer = new Uint8Array([3, 7, 8]).buffer, bytes = new Uint8Array(buffer, 1);
        const error = new TypeError('outer', {cause:bytes});
        const data = {buffer, bytes, error, extra, map:new Map([[bytes, error]])};
        data.self = data;
        let copy;
        if (route === 'page') copy = structuredClone(data, {transfer:[buffer]});
        else {
          const reply = receive(route === 'worker' ? worker : port2);
          (route === 'worker' ? worker : port1).postMessage(data, [buffer]);
          copy = await reply;
        }
        traces.push([route, buffer.byteLength, copy.self === copy, copy.bytes.buffer === copy.buffer,
          copy.map.get(copy.bytes) === copy.error, copy.error instanceof TypeError, copy.error.message,
          copy.error.cause === copy.bytes, copy.bytes.byteOffset, ...copy.bytes,
          reads, Object.hasOwn(copy.extra, 'cause')]);
      }
      const event = new MessageEvent('message');
      return {traces, workerLength:await receive(worker), defaults:[event.data, event.origin,
        event.source, event.lastEventId, event.ports.length, event.bubbles, event.cancelable]};
    } finally {
      worker.terminate();
      URL.revokeObjectURL(url);
      port1.close();
      port2.close();
    }
  });
  console.log('Clone ownership', JSON.stringify(result));
  assert.deepEqual(result, {
    traces:['page', 'port', 'worker'].map(route =>
      [route, 0, true, true, true, true, 'outer', true, 1, 7, 8, 0, false]),
    workerLength:0, defaults:[null, '', null, '', 0, false, false],
  });
}

export async function channelDelivery({page}, base) {
  await page.goto(base + '/two');
  const result = await page.evaluate(async () => {
    const {port1, port2} = new MessageChannel();
    const ports = [], broadcasts = [];
    const delivered = new Promise(resolve => {
      port1.onmessage = e => { ports.push(e.data); resolve(); };
    });
    port2.onmessage = e => ports.push(e.data);
    port1.postMessage('queued');
    port2.postMessage('sent');
    port2.close();
    port2.postMessage('closed');
    port1.postMessage('late');

    const channels = ['match','match','match','match','other'].map(n => new BroadcastChannel(n));
    const [sender, first, second, closed] = channels;
    const original = new Uint8Array([7]);
    try {
      await new Promise(resolve => {
        for (const [index, channel] of channels.entries()) {
          channel.onmessage = ({data, origin}) => {
            const {n, bytes, alias, buffer} = data;
            broadcasts.push([index, n, bytes[0], bytes === alias, bytes.buffer === buffer, origin === location.origin]);
            if (channel === first) bytes[0] = 9;
            if (channel === second && n === 2) resolve();
          };
        }
        for (const n of [1, 2]) {
          sender.postMessage({n, bytes:original, alias:original, buffer:original.buffer});
          original[0]++;
        }
        closed.close();
      });
      await delivered;
      return {ports, broadcasts, sender:original[0]};
    } finally {
      port1.close();
      for (const c of channels) c.close();
    }
  });
  console.log('Channel delivery', JSON.stringify(result));
  assert.deepEqual(result, {
    ports:['sent'], sender:9,
    broadcasts:[[1,1,7,true,true,true], [2,1,7,true,true,true],
                [1,2,8,true,true,true], [2,2,8,true,true,true]],
  });
}

export async function messageNavigation({page, context}, base) {
  const other = await context.newPage();
  try {
    await page.goto(base + '/');
    const otherOrigin = base.replace('127.0.0.1', 'localhost');
    await other.goto(otherOrigin + '/two');
    await other.evaluate(() => {
      window.inbox = [];
      window.listener = new BroadcastChannel('navigation');
      listener.onmessage = e => inbox.push(e.data);
    });
    const seen = await page.evaluate(async wrongOrigin => {
      const frame = document.createElement('iframe');
      document.body.append(frame);
      const log = [];
      const send = label => new Promise(resolve => {
        const child = frame.contentWindow;
        child.onmessage = e => {
          log.push([label, e.data, e.origin === location.origin, e.source === window, e.ports.length]);
          if (e.data === 2) resolve();
        };
        child.postMessage(0, wrongOrigin);
        child.postMessage(1, location.origin);
        child.postMessage(2, location.origin);
      });
      const outgoing = frame.contentWindow;
      const old = new outgoing.BroadcastChannel('navigation');
      old.onmessage = () => log.push('stale');
      await send('before');
      outgoing.onpagehide = () => {
        log.push('pagehide');
        outgoing.postMessage('outgoing', location.origin);
      };
      await new Promise(resolve => { frame.onload = resolve; frame.src = '/two'; });
      await send('after');
      const sender = new BroadcastChannel('navigation');
      const current = new frame.contentWindow.BroadcastChannel('navigation');
      await new Promise(resolve => {
        current.onmessage = e => { log.push(e.data); resolve(); };
        sender.postMessage('current');
      });
      sender.close();
      current.close();
      old.close();
      frame.remove();
      return log;
    }, otherOrigin);
    const unrelated = await other.evaluate(async () => {
      const sender = new BroadcastChannel('navigation');
      await new Promise(resolve => {
        listener.addEventListener('message', e => { if (e.data === 'local') resolve(); });
        sender.postMessage('local');
      });
      listener.close();
      sender.close();
      return inbox;
    });
    console.log('Message navigation', JSON.stringify({seen, unrelated}));
    assert.deepEqual(seen, [
      ['before',1,true,true,0], ['before',2,true,true,0], 'pagehide',
      ['after',1,true,true,0], ['after',2,true,true,0], 'current',
    ]);
    assert.deepEqual(unrelated, ['local']);
  } finally { await other.close(); }
}

// The entry page calls a sibling's helper. Only the constructor's window
// owns the channel, its events and the cloned objects delivered to it.
export async function channelRealms({page}, base) {
  await page.goto(base + '/frames');
  const results = await page.evaluate(async () => {
    const helper = document.querySelector('iframe');
    const create = helper.contentWindow.eval('name => new parent.frames[1].BroadcastChannel(name)');
    const results = [];
    for (const url of ['/two', 'about:blank', 'about:srcdoc']) {
      const frame = document.createElement('iframe');
      if (url === 'about:srcdoc') frame.srcdoc = '<body>';
      else frame.src = url;
      await new Promise(resolve => { frame.onload = resolve; document.body.append(frame); });
      const child = frame.contentWindow;
      const peer = create('realms'), local = new BroadcastChannel('realms');
      // Removing the incumbent after construction must leave the channel alive.
      if (url === 'about:srcdoc') helper.remove();
      const receive = (channel, realm) => new Promise(resolve => {
        channel.onmessage = async e => {
          const {bytes, view, buffer, resizable, track, blob, file, map, set, err, re, date} = e.data;
          const fileText = await file.text();
          resolve({
            channel: channel instanceof realm.BroadcastChannel,
            event: e instanceof realm.MessageEvent,
            origin: e.origin === location.origin,
            source: e.source === null,
            ports: e.ports instanceof realm.Array && Object.isFrozen(e.ports) && e.ports.length === 0,
            data: e.data instanceof realm.Object,
            view: bytes instanceof realm.Uint8Array && view instanceof realm.DataView,
            buffer: buffer instanceof realm.ArrayBuffer && resizable instanceof realm.ArrayBuffer && resizable.resizable && resizable.maxByteLength === 16,
            alias: bytes.buffer === buffer && view.buffer === buffer && track instanceof realm.Uint8Array && track.buffer === resizable && track.length === 3,
            platform: blob instanceof realm.Blob && !(blob instanceof realm.File) && file instanceof realm.File && fileText === 'ok' &&
              map instanceof realm.Map && map.get('k') === bytes && set instanceof realm.Set && set.has(buffer) &&
              err instanceof realm.TypeError && err.cause === buffer && re instanceof realm.RegExp && date instanceof realm.Date,
            value: bytes[0],
          });
        };
      });
      const bytes = new Uint8Array([37, 42]);
      // Tampered TypedArray properties must not affect serialization.
      Object.defineProperty(bytes, Symbol.toStringTag, { value: 'FakeArray', configurable: true });
      Object.defineProperty(bytes, 'byteOffset', { get() { throw new Error('byteOffset getter'); }, configurable: true });
      const resizable = new ArrayBuffer(4, { maxByteLength: 16 });
      const makeMsg = () => ({
        bytes, view: new DataView(bytes.buffer, 1, 1), buffer: bytes.buffer,
        resizable, track: new Uint8Array(resizable, 1),
        blob: new Blob(['hi']), file: new File(['ok'], 'f.txt'),
        map: new Map([['k', bytes]]), set: new Set([bytes.buffer]),
        err: new TypeError('e', { cause: bytes.buffer }), re: /ab/i, date: new Date(1000),
      });
      const there = receive(peer, child);
      local.postMessage(makeMsg());
      results.push(await there);
      const back = receive(local, window);
      peer.postMessage(makeMsg());
      results.push(await back);
      peer.close();
      local.close();
      frame.remove();
    }
    // Cross-process Worker -> sole child iframe recipient must also land in child's realm.
    const wf = document.createElement('iframe');
    wf.src = '/two';
    await new Promise(resolve => { wf.onload = resolve; document.body.append(wf); });
    const wChild = wf.contentWindow;
    const wRecv = new wChild.BroadcastChannel('worker-realm-\ud800');
    const wGot = new Promise(resolve => {
      wRecv.onmessage = e => resolve({
        event: e instanceof wChild.MessageEvent,
        ports: e.ports instanceof wChild.Array && Object.isFrozen(e.ports) && e.ports.length === 0,
        ab: e.data.ab instanceof wChild.ArrayBuffer && !(e.data.ab instanceof ArrayBuffer),
        u8: e.data.u8 instanceof wChild.Uint8Array && e.data.u8.buffer === e.data.ab,
        dv: e.data.dv instanceof wChild.DataView && e.data.dv.buffer === e.data.ab,
        val: e.data.u8[0],
      });
    });
    const wUrl = URL.createObjectURL(new Blob([`
      const bc = new BroadcastChannel('worker-realm-\\ud800');
      const ab = new ArrayBuffer(4, { maxByteLength: 8 });
      const u8 = new Uint8Array(ab);
      u8[0] = 53;
      bc.postMessage({ ab, u8, dv: new DataView(ab) });
      bc.close();
    `], { type: 'text/javascript' }));
    const worker = new Worker(wUrl);
    const workerResult = await wGot;
    worker.terminate();
    URL.revokeObjectURL(wUrl);
    wRecv.close();
    wf.remove();
    return { results, workerResult };
  });
  assert.deepEqual(results.results, Array(6).fill({
    channel:true, event:true, origin:true, source:true, ports:true, data:true,
    view:true, buffer:true, alias:true, platform:true, value:37,
  }));
  assert.deepEqual(results.workerResult, {
    event:true, ports:true, ab:true, u8:true, dv:true, val:53,
  });
}

export async function channelNames({page}, base) {
  await page.goto(base + '/frames');
  const result = await page.evaluate(async () => {
    const catchName = fn => { try { fn(); return 'OK'; } catch (e) { return e.name; } };
    const names = [
      'channel-\ud800',
      'channel-\ud801',
      'channel-\udc00',
      'channel-\ufffd',
      'nul-a\u0000b',
      'nul-a',
      'x'.repeat(2048) + '\ud800',
    ];
    const seen = [];
    const receivers = names.map(n => {
      const c = new BroadcastChannel(n);
      c.onmessage = e => seen.push([n, e.data, c.name === n]);
      return c;
    });
    // Verify BroadcastChannel leaks no own properties and enforces WebIDL coercion.
    const ownKeys = [...Object.getOwnPropertyNames(receivers[0]), ...Object.getOwnPropertySymbols(receivers[0])];
    const nullChannel = new BroadcastChannel(null);
    const coercion = [
      catchName(() => new BroadcastChannel()),
      catchName(() => new BroadcastChannel(Symbol('s'))),
      catchName(() => new BroadcastChannel({ toString() { throw new RangeError('boom'); } })),
      nullChannel.name,
    ];
    nullChannel.close();
    const senders = names.map(n => new frames[0].BroadcastChannel(n));
    // Also verify cross-process Worker distinction between lone surrogates, U+FFFD and NUL bytes.
    const wUrl = URL.createObjectURL(new Blob([`
      const names = ${JSON.stringify(names)};
      const got = [];
      const chs = names.map((n, i) => {
        const c = new BroadcastChannel(n);
        c.onmessage = e => {
          got.push([i, e.data, c.name === n]);
          if (got.length === names.length) {
            for (const ch of chs) ch.close();
            postMessage(got);
          }
        };
        return c;
      });
      const ready = new BroadcastChannel('ready');
      ready.onmessage = () => ready.postMessage('ready');
    `], { type: 'text/javascript' }));
    // Chromium connects a worker's channels later than it delivers what the worker posts,
    // in the order they were made. So only an answer by the last one says that all can hear.
    const ready = new BroadcastChannel('ready');
    const connected = new Promise(resolve => { ready.onmessage = resolve; });
    const worker = new Worker(wUrl);
    const ask = setInterval(() => ready.postMessage('ready?'), 5);
    await connected;
    clearInterval(ask);
    ready.close();
    const workerSeen = new Promise(resolve => { worker.addEventListener('message', e => { if (Array.isArray(e.data)) resolve(e.data); }); });
    const done = new Promise(resolve => {
      const last = receivers[receivers.length - 1];
      const prev = last.onmessage;
      last.onmessage = e => { prev(e); resolve(); };
    });
    senders.forEach((s, i) => s.postMessage(i));
    await done;
    const wGot = await workerSeen;
    worker.terminate();
    URL.revokeObjectURL(wUrl);
    const nameMatches = senders.every((s, i) => s.name === names[i]);
    for (const c of [...senders, ...receivers]) c.close();

    // Closed channel on detached iframe or closing worker must still throw InvalidStateError,
    // and closing/detaching inside a serialization getter must suppress delivery.
    const f = document.createElement('iframe');
    f.src = '/two';
    await new Promise(resolve => { f.onload = resolve; document.body.append(f); });
    const closedBeforeDetach = new f.contentWindow.BroadcastChannel('det');
    const openBeforeDetach = new f.contentWindow.BroadcastChannel('det');
    closedBeforeDetach.close();
    const detachedWin = f.contentWindow;
    f.remove();
    const createdDetached = new detachedWin.BroadcastChannel('det');
    const detachedLifecycle = [
      catchName(() => closedBeforeDetach.postMessage(1)),
      catchName(() => openBeforeDetach.postMessage(1)),
      catchName(() => createdDetached.postMessage(1)),
      (createdDetached.close(), catchName(() => createdDetached.postMessage(1))),
    ];
    const gSender = new BroadcastChannel('getter-close');
    const gRecv = new BroadcastChannel('getter-close');
    const gSeen = [];
    gRecv.onmessage = e => gSeen.push(e.data);
    gSender.postMessage({ get x() { gSender.close(); return 1; } });
    await new Promise(r => setTimeout(r, 40));
    gRecv.close();

    const wCloseUrl = URL.createObjectURL(new Blob([`
      const c = new BroadcastChannel('worker-close');
      c.close();
      self.close();
      let err = 'OK';
      try { c.postMessage(1); } catch (e) { err = e.name; }
      postMessage(err);
    `], { type: 'text/javascript' }));
    const wClose = new Worker(wCloseUrl);
    const workerClosedErr = await new Promise(resolve => { wClose.onmessage = e => resolve(e.data); });
    wClose.terminate();
    URL.revokeObjectURL(wCloseUrl);

    return {
      nameMatches,
      ownKeys,
      coercion,
      sameProcessOk: seen.length === names.length && seen.every(([n, i, ok]) => n === names[i] && ok),
      workerOk: wGot.length === names.length && wGot.every(([i, data, ok]) => i === data && ok),
      detachedLifecycle,
      workerClosedErr,
      gSeen,
    };
  });
  assert.deepEqual(result, {
    nameMatches: true,
    ownKeys: [],
    coercion: ['TypeError', 'TypeError', 'RangeError', 'null'],
    sameProcessOk: true,
    workerOk: true,
    detachedLifecycle: ['InvalidStateError', 'OK', 'OK', 'InvalidStateError'],
    workerClosedErr: 'InvalidStateError',
    gSeen: [],
  });
}
