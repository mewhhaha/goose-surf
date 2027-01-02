# Sourced by the build and compile-only probe. Use a separate cache for
# each release so switching branches never reuses a different archive.
goose_version=v2026.6-40
goose=goose-to-wasm-$goose_version-linux-x64
wtime_version=0.18.64
wtime_rev=571fafc56d1f989544cdb5d97ee055a5479cf814

fetch() {
  local url="$1" path="$2" digest="$3"
  if [[ ! -f "$path" ]]; then curl --fail --location --silent --show-error --retry 2 --output "$path" "$url"; fi
  printf '%s  %s\n' "$digest" "$path" | sha256sum --check --
}

install_goosew() {
  local dest="$1"
  mkdir -p "$dest"
  fetch "https://github.com/mewhhaha/goose-to-wasm/releases/download/$goose_version/$goose.tar.gz" \
    "$dest/$goose.tar.gz" a403f6e2a02e4fdeb5cc3b96187b6ff8bf26b0457ecd24e3dfb529a75a01b5d0
  tar -xf "$dest/$goose.tar.gz" -C "$dest"
}

install_wtime() {
  local dir="$1/wtime-$wtime_version" tag="v$wtime_version"
  mkdir -p "$dir"
  fetch "https://github.com/mewhhaha/wtime/releases/download/$tag/wtime-aot-$tag-x86_64-unknown-linux-gnu.tar.gz" \
    "$dir/compiler.tar.gz" f6e4558d54bc3c5685dcefefd57b246b3f464a2d158b866e3129b80c4e23aa08
  tar -xzf "$dir/compiler.tar.gz" -C "$dir" wtime-aot
  echo "01cd465f896350a71a0c5c5b2fa2ee850a28995f9fbd3bcea050f37c84e1b941  $dir/wtime-aot" | sha256sum --check --
}
