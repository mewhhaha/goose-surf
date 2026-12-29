#!/usr/bin/env bash
# Builds a copy of this checkout whose programs keep their function names, for
# hostprof.mjs --sample. Leaves the checkout and its out/ alone.
#   bash tools/perf/host/build-symbols.sh [DIRECTORY]
set -euo pipefail
root="$(cd "$(dirname "$0")/../../.." && pwd)"
dest="${1:-${TMPDIR:-/tmp}/goose-surf-symbols}"
mkdir -p "$dest"
dest="$(cd "$dest" && pwd)"
# The files as they are now, uncommitted changes included.
(cd "$root" && git ls-files -z --cached --others --exclude-standard | tar --null --ignore-failed-read -T - -cf -) | tar -xf - -C "$dest"
if [[ -d $root/toolchain && ! -e $dest/toolchain ]]; then ln -s "$root/toolchain" "$dest/toolchain"; fi
# Only the linker's strip flag differs from the normal build.
sed -i 's/-Wl,-s,/-Wl,/g' "$dest/build.sh"
KS_SPLIT_BROWSER=1 bash "$dest/build.sh" --browser
# Goose names its functions by a hash. With --debug it gives them the same
# names, and most bodies then hold source places for error messages. Those say
# which function each one came from. Only the names come from that output.
goosew=("$dest"/toolchain/*/bin/goosew)
work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT
name() {
  (cd "$dest" && "${goosew[0]}" "src/$1.goose" --target native -O2 --debug --stack-reserve 64G --c-split-dir "$work/$2" --c-units "$3" -o "$work/$2/$2.c" > /dev/null 2>&1)
  python3 - "$dest" "$work/$2" > "$dest/out/$2.names" <<'PY'
import bisect, collections, glob, re, sys
root, units = sys.argv[1:]
starts = {}
def enclosing(path, line):
    if path not in starts:
        found = []
        try:
            for n, text in enumerate(open(f'{root}/{path}', encoding='utf-8'), 1):
                m = re.match(r'(?:(?:pub|inline|recursive|extern)\s+)*fn\s+(\w+)', text)
                if m: found.append((n, m[1]))
        except OSError: pass
        starts[path] = found
    i = bisect.bisect(starts[path], (line, '~')) - 1
    return f'{starts[path][i][1]} ({path.removeprefix("src/")})' if i >= 0 else None
site = re.compile(r'"([^"]+\.goose)",(\d+)')
entry = re.search(r'g_initialize\(\);(g_fn_\w+)\(\)', open(units + '/unit-entry.c', encoding='latin-1').read())
if entry: print(entry[1], 'main, with what the compiler inlined into it')
for unit in sorted(glob.glob(units + '/unit-*.c')):
    name, seen = None, None
    for text in open(unit, encoding='latin-1'):
        m = re.match(r'G_FN .*?\b(g_fn_\w+)\(.*\{$', text)
        if m: name, seen = m[1], collections.Counter()
        elif name:
            for path, line in site.findall(text):
                fn = enclosing(re.sub(r'\\(\d{3})', lambda o: chr(int(o[1], 8)), path), int(line))
                if fn: seen[fn] += 1
            if text.startswith('}'):
                if seen and not (entry and name == entry[1]): print(name, seen.most_common(1)[0][0])
                name = None
PY
}
mkdir "$work/ks-serve" "$work/ks-engine"
name ks_host ks-serve 8 & name ks_engine ks-engine 12 & wait
echo "KS_HOST=$dest/out/ks-serve"
