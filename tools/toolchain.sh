# Sourced by the build and compile-only probe. Use a separate cache for
# each release so switching branches never reuses a different archive.
goose_version=v2026.6-37
goose=goose-to-wasm-$goose_version-linux-x64
wtime_version=0.18.61
wtime_rev=1b8ec286c2f3dde52de5f1695e09805a59910c2b

fetch() {
  local url="$1" path="$2" digest="$3"
  if [[ ! -f "$path" ]]; then curl --fail --location --silent --show-error --retry 2 --output "$path" "$url"; fi
  printf '%s  %s\n' "$digest" "$path" | sha256sum --check --
}

install_goosew() {
  local dest="$1"
  mkdir -p "$dest"
  fetch "https://github.com/mewhhaha/goose-to-wasm/releases/download/$goose_version/$goose.tar.gz" \
    "$dest/$goose.tar.gz" 20c57ea9def5ac68da7521bdf53628f5366e8768d2f73b4cd551da5e12e79f41
  tar -xf "$dest/$goose.tar.gz" -C "$dest"
}

install_wtime() {
  local dir="$1/wtime-$wtime_version" tag="v$wtime_version"
  mkdir -p "$dir"
  fetch "https://github.com/mewhhaha/wtime/releases/download/$tag/wtime-aot-$tag-x86_64-unknown-linux-gnu.tar.gz" \
    "$dir/compiler.tar.gz" c4983f7d27e3e46e32c82a49d00dee771cc86b3a91c55205e881f4ebd6b85ae9
  tar -xzf "$dir/compiler.tar.gz" -C "$dir" wtime-aot
  echo "6c968c3150dc7c48d3ad692ddf937f86ef3f10da6dc699c9b8b80a29d9d9f8c8  $dir/wtime-aot" | sha256sum --check --
}
