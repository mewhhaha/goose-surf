#!/usr/bin/env bash
# Offline after installing the compiler via tools/toolchain.sh.
set -euo pipefail
cd "$(dirname "$0")/.."
source tools/toolchain.sh
compiler="toolchain/$goose/bin/goosew"
if [[ ! -x "$compiler" ]]; then
  echo 'Install the pinned compiler first with: source tools/toolchain.sh && install_goosew toolchain' >&2
  exit 1
fi

# Goose resolves imports relative to its entry file. Keep all temporary
# modules outside the engine tree. No browser, web assets or WPT data.
dir="$(mktemp -d)"
trap 'rm -rf -- "$dir"' EXIT
ln -s "$PWD"/src/*.goose "$dir/"
cp tools/test-print-margins.goose "$dir/check.goose"
"$compiler" "$dir/check.goose" --target wasm-direct --wasm-max-pages 2048 -O2 -o "$dir/check.wasm"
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
const result = exports.check_margins();
assert.equal(result, 0, 'See return ' + result + ' in tools/test-print-margins.goose');
console.log('Print margin cascade OK: 16 positions, page isolation, invalid blocks, selectors, order, layers, content, screen');
JS
