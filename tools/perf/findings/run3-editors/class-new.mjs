// What `new` costs for each kind of class: plain, with fields, derived, both. 200,000 objects each, small constructor and a longer one.
//   node tools/perf/findings/forms/run.mjs tools/perf/findings/run3-editors/class-new.mjs
export default async ({ page, phase }) => {
  await page.setContent('<!doctype html><p>x');
  await page.evaluate(() => {
    class Base {}
    const long = 'let s = 0; for (let i = 0; i < 8; i++) s += a * i; if (s < 0 || typeof b !== "number") throw 1; this.s = s;';
    const make = (head, sup, body) => new Function('Base', `return class A ${head} constructor(a, b) { ${sup} this.a = a; this.b = b; ${body} } }`)(Base);
    const kinds = window.kinds = {};
    for (const [n, body] of [['', ''], [' long', long]]) {
      kinds['plain' + n] = make('{', '', body);
      kinds['fields' + n] = make('{ a; b;', '', body);
      kinds['derived' + n] = make('extends Base {', 'super();', body);
      kinds['both' + n] = make('extends Base { a; b;', 'super();', body);
    }
    window.go = k => { const C = kinds[k]; let t = 0; for (let i = 0; i < 200000; i++) t += new C(i, 2).a; return t; };
  });
  for (const k of await page.evaluate(() => Object.keys(kinds))) await phase(k, () => page.evaluate(k => { go(k); }, k));
};
