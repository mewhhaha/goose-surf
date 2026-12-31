#!/usr/bin/env python3
"""Bundle the host's internal modules for the Goose script driver."""
import importlib.util
import re
from pathlib import Path
import sys

tools_dir = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("minify_js", tools_dir / "minify-js.py")
minify_mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(minify_mod)

root = tools_dir.parent / 'host'
parts = []
parts.append('(function() { "use strict";')
parts.append((root / 'idna.mjs').read_text().replace('export ', ''))
parts.append((root / 'native-platform.js').read_text())
parts.append((root / 'locale.mjs').read_text().replace('export ', ''))
intl = (root / 'native-intl.mjs').read_text()
parts.append(re.sub(r'^import .*$', '', intl, flags=re.M).replace('export ', ''))
parts.append((root / 'native-crypto.js').read_text())
url = (root.parent / 'src/web/4-a-url.js').read_text()
parts.append(url[:url.index('// A URL as the document reads it:')])
parts.append((root / 'encoding-names.mjs').read_text().replace('export ', ''))
guess = (root / 'guess-encoding.mjs').read_text()
parts.append(re.sub(r'^import .*$', '', guess, flags=re.M).replace('export ', ''))
encoding = (root / 'encoding.mjs').read_text()
parts.append(encoding[encoding.index('const NAMES'):encoding.index('// ------')].replace('export ', ''))
for name in ['duration', 'cookies', 'indexeddb', 'cache-store', 'storage-state', 'url-filter', 'network', 'socket', 'engine', 'shared-memory', 'worker', 'service-worker', 'policy', 'frame', 'history', 'style-updates', 'coverage-css', 'coverage-js', 'scene', 'dom-inspector', 'emulation', 'page', 'jsshell', 'browser']:
    text = (root / f'{name}.mjs').read_text()
    exports = re.findall(r'^export (?:class |const |\{ )(\w+)', text, re.M)
    text = re.sub(r'^(?:import .*|export \{ .*?\};)$', '', text, flags=re.M)
    text = re.sub(r'^export ', '', text, flags=re.M)
    names = ', '.join(exports)
    parts.append(f'const {{ {names} }} = (() => {{\n{text}\nreturn {{ {names} }};\n}})();')
parts.append((root / 'native-driver.js').read_text())
parts.append('})();')
sys.stdout.write(minify_mod.minify_js('\n'.join(parts)))
