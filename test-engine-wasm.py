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
with Page() as page:
    # Fast byte-slice comparison, validation prefix reuse, duplicate bodies,
    # active data init, memory.init, and customSections copy boundaries.
    assert page.run("""(() => {
      const leb = v => { const o = []; while (v >= 128) { o.push(128 | (v & 127)); v >>>= 7; } return [...o, v]; };
      const sec = (k, d) => [k, ...leb(d.length), ...d];
      const hdr = [0, 97, 115, 109, 1, 0, 0, 0];
      // Single-byte flips at every offset across sizes 0..160 must never falsely hit the validation cache.
      for (const pad of [0, 1, 2, 7, 8, 9, 15, 16, 17, 23, 24, 31, 32, 63, 64, 65, 79, 80, 127, 128, 129, 145]) {
        const body = [0, 0x41, 1];
        for (let k = 0; k < pad; k++) body.push(0x01); // nop
        body.push(0x0b);
        const mod = new Uint8Array([
          ...hdr, ...sec(1, [1, 0x60, 0, 1, 0x7f]), ...sec(3, [1, 0]),
          ...sec(10, [1, ...leb(body.length), ...body]),
          ...sec(0, [1, 120, 42]),
        ]);
        if (!WebAssembly.validate(mod)) return 'base-invalid-' + pad;
        if (!WebAssembly.validate(mod)) return 'base-repeat-' + pad;
        // Corrupt header, section id, body op (0x01->0xfe), or trailing custom section length.
        for (const pos of [0, 7, 8, mod.length - 5, mod.length - 4]) {
          const bad = new Uint8Array(mod);
          bad[pos] = pos === mod.length - 4 ? 9 : 0xfe;
          if (WebAssembly.validate(bad)) return 'false-pos-' + pad + '-' + pos;
          if (WebAssembly.validate(bad)) return 'false-pos-rep-' + pad + '-' + pos;
        }
        // Corrupt a single nop in the middle of the code section (must NOT reuse prefix!).
        if (pad > 0) {
          for (const mid of [0, pad >> 1, pad - 1]) {
            const bad = new Uint8Array(mod);
            const at = mod.length - 5 - 1 - pad + mid;
            bad[at] = 0xfe; // invalid opcode
            if (WebAssembly.validate(bad)) return 'mid-reuse-' + pad + '-' + mid;
          }
        }
        // Restore valid module with different trailing custom section (reuses code section prefix).
        const ok2 = new Uint8Array(mod);
        ok2[ok2.length - 1] = 99;
        if (!WebAssembly.validate(ok2)) return 'suffix-valid-' + pad;
        const m = new WebAssembly.Module(ok2);
        const cs = WebAssembly.Module.customSections(m, 'x');
        if (cs.length !== 1 || new Uint8Array(cs[0])[0] !== 99) return 'custom-' + pad;
      }
      // Adjacent functions differing by 1 byte at every offset must not be merged by duplicate-body dedup.
      const baseBody = [0, 0x20, 0];
      for (let i = 0; i < 40; i++) baseBody.push(0x41, 1, 0x6a);
      baseBody.push(0x0b);
      const diffBody = baseBody.slice();
      diffBody[3 + 20 * 3 + 1] = 2; // +41 instead of +40
      const modDup = new Uint8Array([
        ...hdr, ...sec(1, [1, 0x60, 1, 0x7f, 1, 0x7f]), ...sec(3, [3, 0, 0, 0]),
        ...sec(7, [3, 1, 97, 0, 0, 1, 98, 0, 1, 1, 99, 0, 2]),
        ...sec(10, [3,
          ...leb(baseBody.length), ...baseBody,
          ...leb(baseBody.length), ...baseBody,
          ...leb(diffBody.length), ...diffBody]),
      ]);
      const eDup = new WebAssembly.Instance(new WebAssembly.Module(modDup)).exports;
      if (eDup.a(10) !== 50 || eDup.b(10) !== 50 || eDup.c(10) !== 51) return 'dup-mismatch';
      // Active data init, passive memory.init (0/1/non-zero lengths + OOB trap), and customSections.
      const payload = Array.from({length: 73}, (_, i) => (i * 7 + 3) & 255);
      const modBulk = new Uint8Array([
        ...hdr,
        ...sec(1, [1, 0x60, 3, 0x7f, 0x7f, 0x7f, 0]),
        ...sec(3, [1, 0]),
        ...sec(5, [1, 0, 1]),
        ...sec(7, [2, 1, 109, 2, 0, 1, 105, 0, 0]),
        ...sec(12, [2]),
        ...sec(10, [1, 12, 0, 0x20, 0, 0x20, 1, 0x20, 2, 0xfc, 8, 1, 0, 0x0b]),
        ...sec(11, [2,
          0, 0x41, 16, 0x0b, ...leb(payload.length), ...payload,
          1, ...leb(payload.length), ...payload]),
        ...sec(0, [1, 99, ...payload]),
      ]);
      const mBulk = new WebAssembly.Module(modBulk);
      const csBulk = new Uint8Array(WebAssembly.Module.customSections(mBulk, 'c')[0]);
      if (csBulk.length !== payload.length || csBulk.some((v, i) => v !== payload[i])) return 'custom-bulk';
      const {m: mem, i: init} = new WebAssembly.Instance(mBulk).exports;
      const u8 = new Uint8Array(mem.buffer);
      for (let i = 0; i < payload.length; i++) if (u8[16 + i] !== payload[i]) return 'active-' + i;
      init(200, 0, 0); // zero-length copy must succeed
      init(200, 5, 68);
      for (let i = 0; i < 68; i++) if (u8[200 + i] !== payload[5 + i]) return 'passive-' + i;
      let trapped = false;
      try { init(65530, 0, 10); } catch (e) { trapped = e instanceof WebAssembly.RuntimeError; }
      if (!trapped) return 'no-trap';
      return 'ok';
    })()""") == 'ok'
print('Wasm results, suspended calls, nested generators, views and proxy depth passed')
