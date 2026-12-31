#!/usr/bin/env python3
"""Page code must not reach Wasm values in use, or bytes of buffers it was not given."""
import json
from pathlib import Path
import subprocess
import sys

root = Path(__file__).resolve().parent
engine = sys.argv[1] if len(sys.argv) > 1 else root / 'out/ks-engine'
setup = r"""
globalThis.section = (id, ...items) => { const b = [items.length, ...items.flat()]; return [id, b.length, ...b]; };
globalThis.module = (types, funcs, exports, bodies, rest = [], data = []) => new WebAssembly.Module(new Uint8Array([
  0,97,115,109,1,0,0,0, ...section(1, ...types), ...section(2, [1,109,1,104,0,0]), ...section(3, ...funcs.map(x => [x])),
  ...rest, ...section(7, ...exports.map(([n, i]) => [1, n.charCodeAt(0), 0, i])),
  ...section(10, ...bodies.map(b => [b.length + 2, 0, ...b, 11])), ...data]));
globalThis.log = [];
globalThis.settle = p => p.then(v => log.push(v), e => log.push(String(e)));
// h: () -> (externref, i32), k: (i64) -> i64, t: () -> externref gives the first result of h
globalThis.pair = module([[96,0,2,111,127],[96,1,126,1,126],[96,0,1,111]], [1,2], [['k',1],['t',2]], [[32,0],[16,0,26]]);
// h: () -> i32, k as above, t: (externref) -> externref calls h and gives its argument
globalThis.local = module([[96,0,1,127],[96,1,126,1,126],[96,1,111,1,111]], [1,2], [['k',1],['t',2]], [[32,0],[16,0,26,32,0]]);
// h: () -> i32, t: () -> i32 calls h and loads address 0, where 11 is
globalThis.load = module([[96,0,1,127]], [0], [['t',1]], [[16,0,26,65,0,40,2,0]],
  section(5, [0,1]), section(11, [0,65,0,11,4,11,0,0,0]));
globalThis.waiting = [];
globalThis.wait = () => new Promise(r => waiting.push(r));
globalThis.start = () => settle(WebAssembly.promising(
  new WebAssembly.Instance(load, {m:{h:new WebAssembly.Suspending(wait)}}).exports.t)());
"""


class Page:
    def __enter__(self):
        self.process = subprocess.Popen([engine, root / 'out/assets'], stdin=subprocess.PIPE,
                                        stdout=subprocess.PIPE, text=True)
        self.send(t='commit', url='https://fixture.invalid/', html='<!doctype html><body>',
                  metrics={'width':640, 'height':480})
        self.run(setup + '0')
        return self

    def __exit__(self, *_):
        self.process.stdin.close()
        self.process.wait()

    def send(self, **message):
        self.process.stdin.write(json.dumps(message) + '\n')
        self.process.stdin.flush()
        result = None
        for line in self.process.stdout:
            event = json.loads(line)
            if 'idle' in event:
                return result
            if 'id' in event:
                result = event['result']
        raise AssertionError(f'engine stopped: {self.process.wait()}')

    def run(self, source):
        result = self.send(t='cdp', id=1, method='Runtime.evaluate',
                           params={'expression':source, 'returnByValue':True})
        assert 'exceptionDetails' not in result, result
        return result['result'].get('value')

    def collect(self):
        self.run('(function f(n) { const a = [1,n]; return n ? f(n-1) + a[0] : 0; })(60)')
        self.send(t='cdp', id=2, method='HeapProfiler.collectGarbage')


with Page() as page:
    # Converting the second result calls into Wasm. The first one is kept.
    assert page.run("""(() => { let e; e = new WebAssembly.Instance(pair, {m:{h:() =>
      ['mine', {valueOf() { e.k(123n); return 1; }}]}}).exports; return e.t(); })()""") == 'mine'
    # The same while the frames of a suspended call have been put back.
    page.run("""{ let e; e = new WebAssembly.Instance(local, {m:{h:new WebAssembly.Suspending(async () =>
      ({valueOf() { e.k(123n); return 1; }}))}}).exports; settle(WebAssembly.promising(e.t)('mine')); } 0""")
    assert page.run('log') == ['mine']

with Page() as page:
    # Only the promise knows of these instances. Their memory stays theirs.
    page.run('for (let i = 0; i < 6; i++) start(); 0')
    for _ in range(3):
        page.collect()
    page.run("""globalThis.others = Array.from({length:12}, () => new WebAssembly.Memory({initial:1}));
      for (const m of others) new Uint8Array(m.buffer).fill(77);
      for (const go of waiting) go(1); 0""")
    assert page.run('log') == [11] * 6
    # Once the calls are over the instances can go.
    page.run('waiting.length = 0; others = null; 0')
    for _ in range(3):
        page.collect()
    usage = page.send(t='cdp', id=3, method='Runtime.getHeapUsage')
    assert usage['backingStorageSize'] < 65536, usage

with Page() as page:
    # Generators within generators run out of stack as calls do.
    for body in ('yield* g()', 'g().next()'):
        assert page.run('(() => { function* g() { %s } try { g().next(); } catch (e) { return e.name; } })()'
                        % body) == 'RangeError'
    assert page.run('(() => { function* g(n) { if (n) yield* g(n-1); yield n; } return [...g(1000)].length; })()') == 1001
with Page() as page:
    # A view that lies about its place gives nothing of the buffers around it.
    page.run("""globalThis.lie = (view, name, value) => Object.defineProperty(view, name, {value});
      globalThis.near = () => Array.from({length:8}, () => new Uint8Array(4096).fill(65));
      globalThis.tried = f => { try { return f(); } catch (e) { return e.name; } }; 0""")
    assert page.run("""(() => { const u = new Uint8Array(16), others = near();
      tried(() => crypto.getRandomValues(lie(u, 'byteLength', 4096)));
      return others.every(o => o.every(x => x === 65)); })()""")
    # The name of the custom section is there, its other 1024 bytes are not.
    assert page.run("""(() => { const u = new Uint8Array([0,97,115,109,1,0,0,0,0,130,8,1,120]), others = near();
      return tried(() => new WebAssembly.Module(lie(u, 'byteLength', 1037))); })()""") == 'RangeError'
    for name, value in (('byteOffset', '-8'), ('byteOffset', '1e9'), ('buffer', '{}'), ('byteLength', 'NaN')):
        page.run(f"tried(() => WebAssembly.validate(lie(new Uint8Array(16), '{name}', {value}))); 0")
        page.run(f"tried(() => crypto.getRandomValues(lie(new Uint8Array(16), '{name}', {value}))); 0")
    assert page.run("""(() => { const others = near(), image = new ImageData(64, 64);
      lie(image.data, 'buffer', new Uint8Array(new ArrayBuffer(200000), 199999));
      const c = document.createElement('canvas').getContext('2d');
      tried(() => c.putImageData(image, 0, 0));
      return c.getImageData(0, 0, 64, 64).data.every(x => x === 0); })()""")
    assert page.run("crypto.getRandomValues(new Uint8Array(new ArrayBuffer(64), 8, 32)).some(x => x)")
with Page() as page:
    # Deeply nested Proxies recurse through native frames; the guard turns the
    # former crash into a RangeError while shallow proxies keep working.
    for op in ('p.x', 'p.x = 1', "'x' in p", 'delete p.x', 'Object.keys(p)',
               'p()', 'Object.getPrototypeOf(p)', 'Object.getOwnPropertyDescriptor(p, "x")',
               'Object.defineProperty(p, "x", {value: 1})', '({}) instanceof p'):
        assert page.run("""(() => { let p = function(){};
          for (let i = 0; i < 100000; i++) p = new Proxy(p, {});
          try { %s; return 'ok'; } catch (e) { return e.name; } })()""" % op) == 'RangeError', op
    assert page.run("(() => { let p = {x: 7}; for (let i = 0; i < 200; i++) p = new Proxy(p, {}); return p.x; })()") == 7
    assert page.run("(() => new Proxy({}, {get() { return 42; }}).foo)()") == 42
print('Wasm results, suspended calls, nested generators, views and proxy depth passed')
