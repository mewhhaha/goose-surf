// A test that is still waiting for its answer when the same test, further in,
// meets its first inherited getter. That changes the compiled test in place.
{
  class Late { get z() { return 's'; } }
  class Falsy { get z() { return 0; } }
  for (const what of ['o.z', 'o.z === "s"']) for (const turns of [3, 300]) {
    const wrong = [];
    for (const at of [0, 10, 13, 100, 103, 1000, 1003, 3000]) {
      const test = Function('o', 'turns', `let r = 0; for (let i = 0; i < turns; i++) if (${what}) r += 1; else r += 10; return r`);
      let reads = at;
      const proxy = answer => new Proxy({}, {get() { if (reads-- === 0) { test(new Late(), turns); test(new Falsy(), turns); } return answer; }});
      for (let i = 0; i < 30 || reads > -5; i++) {
        const answer = i & 1 ? 's' : 0, right = answer ? turns : 10 * turns;
        if (test({z: answer}, turns) !== right || test(proxy(answer), turns) !== right) wrong.push(at + ':' + i);
      }
    }
    console.log(what, turns, 'wrong:', wrong.join());
  }
  // Getters that end a recursion through their own test, and ones without an end.
  class Deep {
    constructor(n) { this.n = n; }
    get some() { if (this.n-- === 0) return 1; if (this.some) return 1; return 0; }
    get same() { if (this.n-- === 0) return 's'; if (this.same === 's') return 's'; return 0; }
    get forever() { if (this.forever) return 1; return 0; }
    get always() { if (this.always === 's') return 1; return 0; }
    get caught() { try { if (this.n-- === 0) throw new Error('end'); if (this.caught) return 1; } finally { this.n += 2; } return 0; }
  }
  for (const key of ['some', 'same', 'forever', 'always', 'caught', 'some', 'same']) {
    const seen = new Set();
    for (let i = 0; i < 60; i++) try { seen.add(new Deep(i % 2 ? 200 : 3)[key]); } catch (e) { seen.add(e.name); }
    console.log(key, [...seen].join());
  }
}
