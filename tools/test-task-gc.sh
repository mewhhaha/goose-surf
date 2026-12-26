#!/usr/bin/env bash
# Run after build.sh has installed the pinned compiler.
set -euo pipefail
cd "$(dirname "$0")/.."
source tools/toolchain.sh
dir=$(mktemp -d)
trap 'rm -rf -- "$dir"' EXIT
ln -s "$PWD"/src/*.goose "$dir/"
cp tools/test-task-gc.goose "$dir/check.goose"
"toolchain/$goose/bin/goosew" "$dir/check.goose" --target wasm-direct --wasm-max-pages 4096 -O2 -o "$dir/check.wasm"
node --input-type=module - "$dir/check.wasm" <<'JS'
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const module = new WebAssembly.Module(readFileSync(process.argv[2]));
const imports = {};
for (const {module: ns, name} of WebAssembly.Module.imports(module)) {
  (imports[ns] ??= {})[name] = () => { throw Error('Unexpected host call ' + ns + '.' + name); };
}
const {exports} = new WebAssembly.Instance(module, imports);
exports._start();
const result = exports.check_policy();
assert.equal(result, 0, 'See return ' + result + ' in tools/test-task-gc.goose');
console.log('Task GC policy checks passed');
JS
