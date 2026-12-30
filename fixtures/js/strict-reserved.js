// Strict-mode reserved identifiers are early SyntaxErrors before evaluation,
// while sloppy bindings and IdentifierName property/method names remain valid.
function strictResult(source) {
  let count = 0;
  try { return ['ok', eval(source), count]; }
  catch (e) { return [e.name, count]; }
}

// Early error before side effects in strict mode (Test262 negative-early.js).
T(() => strictResult('"use strict"; count++; var let = 1;'));
T(() => strictResult('"other"; \'use strict\'\ncount++; var let = 1;'));
T(() => strictResult('"use strict"; count++; var l\\u0065t = 1;'));
T(() => strictResult('"use strict"; count++; function dead() { var let = 1; }'));
T(() => strictResult('count++; function f() { "use strict"; var let = 1; }'));
T(() => strictResult('count++; class C { m() { var let = 1; } }'));
T(() => strictResult('count++; class C { static { var let = 1; } }'));
T(() => strictResult('count++; class C { x = let; }'));
T(() => strictResult('count++; class let {}'));
T(() => strictResult('count++; (class let {});'));
T(() => strictResult('count++; class static {}'));

// All strict-mode binding, reference, destructuring, catch, and label contexts.
T(() => strictResult('"use strict"; count++; let let = 1;'));
T(() => strictResult('"use strict"; count++; const let = 1;'));
T(() => strictResult('"use strict"; count++; var { a: let } = { a: 1 };'));
T(() => strictResult('"use strict"; count++; var { let } = { let: 1 };'));
T(() => strictResult('"use strict"; count++; var [let] = [1];'));
T(() => strictResult('"use strict"; count++; var [...let] = [1];'));
T(() => strictResult('"use strict"; count++; for (var let in { a: 1 }) {}'));
T(() => strictResult('"use strict"; count++; for (var let of [1]) {}'));
T(() => strictResult('"use strict"; count++; for (let in { a: 1 }) {}'));
T(() => strictResult('"use strict"; count++; function let() {}'));
T(() => strictResult('"use strict"; count++; (function let() {});'));
T(() => strictResult('"use strict"; count++; function f(let) {}'));
T(() => strictResult('"use strict"; count++; let => 1;'));
T(() => strictResult('"use strict"; count++; (let) => 1;'));
T(() => strictResult('"use strict"; count++; try {} catch (let) {}'));
T(() => strictResult('"use strict"; count++; try {} catch ({ a: let }) {}'));
T(() => strictResult('"use strict"; count++; try {} catch ({ let }) {}'));
T(() => strictResult('"use strict"; count++; let;'));
T(() => strictResult('"use strict"; count++; let = 1;'));
T(() => strictResult('"use strict"; count++; ({ let });'));
T(() => strictResult('"use strict"; count++; let: ;'));

// Retroactive "use strict" directive checks function names and formal parameters.
T(() => strictResult('count++; function let() { "use strict"; }'));
T(() => strictResult('count++; (function let() { "use strict"; });'));
T(() => strictResult('count++; function f(let) { "use strict"; }'));
T(() => strictResult('count++; let => { "use strict"; };'));
T(() => strictResult('count++; (let) => { "use strict"; };'));
T(() => strictResult('count++; ({ m(let) { "use strict"; } });'));
T(() => strictResult('count++; function f(static) { "use strict"; }'));
T(() => strictResult('count++; function eval() { "use strict"; }'));

// All 9 strict-mode future reserved words rejected in strict mode.
for (const word of ['implements', 'interface', 'let', 'package', 'private', 'protected', 'public', 'static', 'yield']) {
  T(() => strictResult('"use strict"; count++; var ' + word + ' = 1;'));
}

// Direct vs indirect eval strictness inheritance.
T(() => { 'use strict'; return eval('var let = 1'); });
T(() => { 'use strict'; return (0, eval)('var let = 41; let + 1'); });

// Sloppy mode bindings and references remain allowed.
T(() => strictResult('count++; var let = 1; let'));
T(() => strictResult('count++; var l\\u0065t = 2; let'));
T(() => strictResult('count++; var { a: let } = { a: 3 }; let'));
T(() => strictResult('count++; var [let] = [4]; let'));
T(() => strictResult('count++; function let(static) { return static + 1; } let(5)'));
T(() => strictResult('count++; (let => let + 1)(6)'));
T(() => strictResult('count++; ({ m() { var let = 8; return let; } }).m()'));
T(() => strictResult('"use\\x20strict"; count++; var let = 9; let'));
T(() => strictResult('"use strict" + ""; count++; var let = 10; let'));
T(() => strictResult('function f() { "use strict"; } count++; var let = 11; let'));
T(() => strictResult('var implements = 1, interface = 2, package = 3, private = 4, protected = 5, public = 6, static = 7, yield = 8; implements + interface + package + private + protected + public + static + yield'));

// Valid IdentifierName / keyword uses in strict mode remain allowed.
T(() => strictResult('"use strict"; ({ let: 1, static: 2 }).let + ({ let: 1, static: 2 }).static'));
T(() => strictResult('"use strict"; const o = { let() { "use strict"; return 4; }, get static() { "use strict"; return 5; } }; o.let() + o.static'));
T(() => strictResult('"use strict"; var { let: x, static: y } = { let: 6, static: 7 }; x + y'));
T(() => strictResult('"use strict"; class C { let = 8; static static = 9; yield() { return 10; } } new C().let + C.static + new C().yield()'));
T(() => strictResult('"use strict"; let a = 1; const b = 2; a + b'));
T(() => strictResult('"use strict"; function* g() { yield 12; } g().next().value'));
