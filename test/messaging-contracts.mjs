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
        channel.onmessage = e => {
          const {bytes, buffer} = e.data;
          resolve({
            channel: channel instanceof realm.BroadcastChannel,
            event: e instanceof realm.MessageEvent,
            origin: e.origin === location.origin,
            source: e.source === null,
            data: e.data instanceof realm.Object,
            view: bytes instanceof realm.Uint8Array,
            buffer: buffer instanceof realm.ArrayBuffer,
            alias: bytes.buffer === buffer,
            value: bytes[0],
          });
        };
      });
      const bytes = new Uint8Array([37]);
      const there = receive(peer, child);
      local.postMessage({bytes, buffer:bytes.buffer});
      results.push(await there);
      const back = receive(local, window);
      peer.postMessage({bytes, buffer:bytes.buffer});
      results.push(await back);
      peer.close();
      local.close();
      frame.remove();
    }
    return results;
  });
  assert.deepEqual(results, Array(6).fill({
    channel:true, event:true, origin:true, source:true, data:true,
    view:true, buffer:true, alias:true, value:37,
  }));
}

export async function channelNames({page}, base) {
  await page.goto(base + '/frames');
  const result = await page.evaluate(async () => {
    const name = 'channel-\ud800';
    const sender = new frames[0].BroadcastChannel(name);
    const wrong = new BroadcastChannel('channel-\ufffd');
    const right = new BroadcastChannel(name);
    const seen = [];
    wrong.onmessage = () => seen.push('replacement');
    const done = new Promise(resolve => { right.onmessage = () => resolve(); });
    sender.postMessage(1);
    await done;
    for (const c of [sender, wrong, right]) c.close();
    return [sender.name === name, seen];
  });
  assert.deepEqual(result, [true, []]);
}
