// Six trusted sources only. This comparison runs no browser, wrapper or scorecard suite.
// node tools/wpt-test262-pilot.mjs --self-test
// node tools/wpt-test262-pilot.mjs --map WPT MANIFEST.json
// node --experimental-vm-modules tools/wpt-test262-pilot.mjs --compare-node WPT MANIFEST.json
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const wpt = 'ed5a113c628a2fe255aad1861b2b6e6c230b1817';
const vendor = '2e58f87d8350ad51224617a041c6e041d52f8444';
const manifestSha256 = 'eafdc124a9e848c038ea79d281224b6189eb3ace8736a6077d58e754c482bfe4';
const root = 'third_party/test262/';
const pilot = [
  'intl402/NumberFormat/prototype/format/default-value.js',
  'intl402/NumberFormat/constructor-options-numberingSystem-invalid.js',
  'language/statements/with/strict-script.js',
  'language/module-code/export-default-generator-declaration-binding.js',
  'language/line-terminators/comment-single-lf.js',
  'language/expressions/this/S11.1.1_A3.1.js',
];

function load(dir, file) {
  const pins = JSON.parse(readFileSync(new URL('../test/scorecard-manifest.json', import.meta.url)));
  assert.equal(pins.revisions.wpt, wpt);
  const bytes = readFileSync(file);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), manifestSha256);
  const manifest = JSON.parse(bytes);
  assert.equal(manifest.version, 9);
  assert.equal(manifest.url_base, '/');
  const git = (...args) => execFileSync('git', ['--no-replace-objects', '-C', dir, ...args], { encoding: 'utf8' });
  assert.equal(git('rev-parse', 'HEAD').trim(), wpt);
  // Read immutable blobs only. An edited working copy cannot change what runs.
  function blob(path) {
    const id = git('rev-parse', wpt + ':' + path).trim();
    return { path, id, source: git('cat-file', 'blob', id) };
  }
  assert.equal(blob(root + 'vendored.toml').source.match(/^rev = "([a-f0-9]+)"$/m)?.[1], vendor);
  const helpers = ['assert.js', 'sta.js'].map(name => blob(root + 'harness/' + name));
  const sources = pilot.map(name => blob(root + 'test/' + name));
  // Use the WPT environment's PyYAML, retaining noStrict and features as well.
  const headers = sources.map(({ source }) => source.match(/\/\*---([\s\S]*?)---\*\//)[1]);
  const parseHeaders = 'import json,sys,yaml; json.dump([yaml.safe_load(s) for s in json.load(sys.stdin)],sys.stdout)';
  const metadata = JSON.parse(execFileSync('python3', ['-I', '-c', parseHeaders], {
    input: JSON.stringify(headers), encoding: 'utf8',
  }));
  const cases = sources.map(({ path, id, source }, i) => {
    const entry = path.split('/').reduce((node, key) => node[key], manifest.items.test262);
    assert.equal(entry.length, 2);
    assert.equal(entry[0], id);
    const [url, extras] = entry[1];
    const { flags = [], features = [], includes = [], negative = null } = metadata[i];
    assert.deepEqual(includes, []); // No extra includes in these six.
    assert.ok(flags.length <= 1 && flags.every(f => ['module', 'onlyStrict', 'noStrict'].includes(f)));
    const mode = flags.includes('module') ? 'module' : flags.includes('onlyStrict') ? 'strict-script' :
      flags.includes('noStrict') ? 'non-strict-script' : 'script';
    const suffix = mode === 'module' ? '-module' : mode === 'strict-script' ? '.strict' : '';
    assert.equal(url, path.slice(0, -3) + '.test262' + suffix + '.html');
    return { type: 'test262', url: '/' + url, extras, path, blob: id, flags, features, includes,
      mode, negative, source };
  });
  return { helpers, cases };
}

function classify(expected, event) {
  if (event.kind === 'completed') return expected ? 'missing-throw' : 'completed';
  if (event.kind !== 'throw') return event.kind;
  if (!event.phase || !event.type) return 'unverified';
  if (!expected) return event.type === 'Test262Error' ? 'assertion-failure' : 'unexpected-error';
  if (event.phase !== expected.phase) return 'wrong-phase';
  return event.type === expected.type ? 'expected-throw' : 'wrong-type';
}

// Phase comes from the operation that actually threw. Helpers run as separate scripts.
async function observe({ source, path, mode, negative }, helpers) {
  if (mode === 'module' && !vm.SourceTextModule) return { kind: 'unsupported-module' };
  const context = vm.createContext();
  const options = { timeout: 4000 };
  let phase = 'setup';
  try {
    for (const helper of helpers) {
      new vm.Script(helper.source, { filename: helper.path }).runInContext(context, options);
    }
    phase = 'parse';
    const unit = mode === 'module' ? new vm.SourceTextModule(source, { context, identifier: path }) :
      new vm.Script((mode === 'strict-script' ? '"use strict";\n' : '') + source, { filename: path });
    // Never evaluate the body of a parse-negative case even if compilation succeeded.
    if (negative?.phase === 'parse') return { kind: 'unexpected-parse-success' };
    if (mode === 'module') {
      phase = 'resolution';
      if (unit.dependencySpecifiers.length) return { kind: 'unsupported-import' };
      await unit.link(() => { throw new Error('No imports in this pilot'); });
      phase = 'runtime';
      await unit.evaluate(options);
    } else {
      phase = 'runtime';
      unit.runInContext(context, options);
    }
    return { kind: 'completed' };
  } catch (error) {
    const type = error?.constructor?.name ?? null;
    const kind = error?.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT' ? 'timeout' :
      phase === 'setup' ? 'setup-error' : 'throw';
    return { kind, phase, type };
  }
}

async function selfTest() {
  const parse = { phase: 'parse', type: 'SyntaxError' };
  const runtime = { phase: 'runtime', type: 'Test262Error' };
  const thrown = 'function Test262Error() {} throw new Test262Error()';
  const moduleControl = vm.SourceTextModule ? 'completed' : 'unsupported-module';
  const controls = [
    ['1 + 1', null, 'completed'],
    ['with ({}) {}', parse, 'expected-throw', 'strict-script'],
    ['with ({}) {}', null, 'completed', 'non-strict-script'],
    ['export default 1; if (this !== undefined) throw new Error()', null, moduleControl, 'module'],
    [thrown, runtime, 'expected-throw'],
    [thrown, null, 'assertion-failure'],
    ['try { throw new RangeError() } catch (e) { if (!(e instanceof RangeError)) throw e }', null, 'completed'],
    ['throw new SyntaxError()', null, 'unexpected-error'],
    ['throw new RangeError()', runtime, 'wrong-type'],
    ['1', runtime, 'missing-throw'],
    ['throw new SyntaxError()', parse, 'unexpected-parse-success'],
    ['1', runtime, 'setup-error', 'script', [{ source: thrown }]],
  ];
  for (const [source, negative, want, mode = 'script', helpers = []] of controls) {
    const event = await observe({ source, mode, negative, path: 'control.js' }, helpers);
    assert.equal(classify(negative, event), want, source);
  }
  assert.equal(classify(parse, { kind: 'throw', type: 'SyntaxError' }), 'unverified');
  const result = await observe({ source: 'throw new SyntaxError()', path: 'control.js' }, []);
  assert.equal(classify(parse, result), 'wrong-phase');
  console.log(`Verified ${controls.length + 2} synthetic controls. Module ${moduleControl}. No WPT cases executed.`);
}

const [action, dir, file] = process.argv.slice(2);
if (action === '--self-test') {
  await selfTest();
} else if (['--map', '--compare-node'].includes(action) && dir && file) {
  const { helpers, cases } = load(dir, file);
  const compare = action === '--compare-node';
  const rows = [];
  for (const { source, ...row } of cases) {
    if (compare) {
      const event = await observe({ ...row, source }, helpers);
      row.comparison = { event, classification: classify(row.negative, event) };
    }
    rows.push(row);
  }
  console.log(JSON.stringify({
    wpt, manifestSha256, vendor, defaultIncludes: helpers.map(({ path, id }) => ({ path, blob: id })),
    comparisonEngine: compare ? { name: 'node:vm', version: process.version, v8: process.versions.v8 } : null,
    wrapperExecutions: 0, rows,
  }, null, 2));
} else {
  throw new Error('Expected --self-test or (--map | --compare-node) WPT MANIFEST.json');
}
