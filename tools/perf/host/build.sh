#!/usr/bin/env bash
# Builds a browser that records its system calls in out/host-trace/out. The
# checkout and its out/ks-* files stay as they are.
set -euo pipefail
cd "$(dirname "$0")/../../.."
root="$PWD" dir="$PWD/out/host-trace"
mkdir -p "$dir" toolchain
rm -rf "${dir:?}"/{src,host,fonts,tools,build.sh}
cp -r src host fonts tools build.sh "$dir/"
ln -sfn "$root/toolchain" "$dir/toolchain"
python3 - "$dir/src" tools/perf/host/recorder.goose <<'PY'
import re, sys
from pathlib import Path
src = Path(sys.argv[1])
p = src / 'ks_linux_host.goose'
text = p.read_text()
extern = 'extern fn host_syscall('
if text.count(extern) != 1: sys.exit('ks_linux_host.goose: host_syscall not found')
text = re.sub(r'(?<!extern fn )\bhost_syscall\(', 'tr_syscall(', text)
p.write_text(text + Path(sys.argv[2]).read_text())
# ks-serve passes few of its variables on to the factory.
p = src / 'ks_host_io.goose'
text, n = re.subn(r'let limit_names: const u8\[:\]\[5\] = \[', 'let limit_names: const u8[:][6] = [\n        "KSTRACE_FILE",', p.read_text())
if n != 1: sys.exit('ks_host_io.goose: the list of variables for the factory changed')
p.write_text(text)
p = src / 'ks_page.goose'
text = p.read_text()
out = '{ write_stdout(es.out[..]); es.out.clear(); }\n    flush_stdout();\n'
if text.count(out) != 1: sys.exit('ks_page.goose: the place that answers ks-serve changed')
p.write_text(text.replace(out, '{ let since = ks_tr_now(); write_stdout(es.out[..]); flush_stdout(); ks_tr_out(es.out[..], since); es.out.clear(); }\n    flush_stdout();\n')
             + 'extern fn ks_tr_now() -> i64;\nextern fn ks_tr_out(data: const u8[:], since: i64);\n')
PY
bash "$dir/build.sh" --browser > "$dir/build.log" 2>&1 || {
  grep -E -A3 'error|Error' "$dir/build.log" | head -40 >&2
  echo "Build failed. See $dir/build.log" >&2
  exit 1
}
echo "Built $dir/out/ks-serve"
