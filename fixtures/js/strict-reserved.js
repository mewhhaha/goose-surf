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

// Writes fail before any code runs, including writes hidden in patterns.
for (const name of ['eval', 'arguments', '\\u0065val']) {
  for (const target of [
    'var #', 'let #', 'const # = 1', 'function f(#) {}', 'try {} catch ({a: #}) {}',
    '# = 1', '(#) += 1', '# ||= 1', '++#', '(#)--', 'delete (#)',
    '({a: #} = {})', '({# = 1} = {})', '[...#] = []', 'var {a: [#]} = {}',
    'for (# in {}) {}', 'for ({a: #} of []) {}', 'function nested() { # = 1; }',
  ]) {
    T(() => strictResult('"use strict"; count++; ' + target.replace('#', name)));
  }
}
T(() => strictResult('"use strict"; typeof eval + typeof arguments'));
T(() => strictResult('"use strict"; let o = { eval: 1 }; ++o.eval; ({x: o.arguments} = {x: 2}); o.eval + o.arguments'));
T(() => strictResult('"use strict"; const {eval: x, arguments: y} = {eval: 1, arguments: 2}; x + y'));

// A directive rejects non-simple parameters even when strictness is inherited.
for (const header of [
  'function f(x = 0)', 'function f(...x)', 'function f({a: x})', 'function f(\\u006cet)',
  '({a: let}) =>', 'async let =>', 'async (x = 0) =>', '(arguments) =>',
]) {
  T(() => strictResult('count++; ' + header + ' { "first"; "use strict"; }'));
}
T(() => strictResult('"use strict"; count++; function f(x = 1) { "use strict"; }'));
T(() => strictResult('"use strict"; function f(x = 1) { return x; } f()'));
T(() => strictResult('count++; ({set x(let) { "use strict"; }})'));
T(() => strictResult('count++; ({m({x}) { "use strict"; }})'));
T(() => strictResult('({m(eval, arguments) {return eval + arguments}}).m(1, 2)'));
T(() => strictResult('({set x(eval) {count = eval}}).x = 2'));
T(() => strictResult('function f(let, eval, arguments) {return let + eval + arguments} f(1, 2, 3)'));
T(() => strictResult('let: break let; \\u006cet: while (false) continue let; 1'));
T(() => strictResult('"use strict"; count++; \\u006cet: ;'));
T(() => strictResult('try {throw 3} catch (let) {let}'));

for (const body of [
  'm(eval) {}', 'static { eval = 1; }', 'static { arguments; }', 'x = arguments',
  'x = () => arguments', 'x = ({arguments})', 'static x = let', 'set x(static) {}',
]) T(() => strictResult('count++; class C { ' + body + ' }'));
T(() => strictResult('class C { x = function() {return arguments[0]} } new C().x(4)'));
T(() => strictResult('class C { m() {return arguments[0]} } new C().m(5)'));

// Generator expressions bind their name inside, declarations bind it outside.
for (const source of [
  'function* g(yield) {}', 'function* g(x = yield 1) {}', '(function* yield() {})',
  'function* g() {var yield}', 'function* g() {({yield})}', 'function* g() {yield: ;}',
  'function* g() {(yield) => 0}', 'function* g() {function yield() {}}',
  'function* g() {var \\u0079ield}', 'function* g() {var x = 1 + yield}',
]) T(() => strictResult('count++; ' + source));
T(() => strictResult('function* yield() { yield 3 } yield().next().value'));
T(() => strictResult('function* g() {function f(yield){return yield} yield f(7)} g().next().value'));
