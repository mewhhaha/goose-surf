# Sourced by the build and compile-only probe. Use a separate cache for
# each release so switching branches never reuses a different archive.
goose_version=v2026.6-33
goose=goose-to-wasm-$goose_version-linux-x64
wtime_version=0.18.58
wtime_rev=f634d3899ebb3f01a8995cbdf0bf3c5bf0453c65

fetch() {
  local url="$1" path="$2" digest="$3"
  if [[ ! -f "$path" ]]; then curl --fail --location --silent --show-error --retry 2 --output "$path" "$url"; fi
  printf '%s  %s\n' "$digest" "$path" | sha256sum --check --
}

install_goosew() {
  local dest="$1"
  mkdir -p "$dest"
  fetch "https://github.com/mewhhaha/goose-to-wasm/releases/download/$goose_version/$goose.tar.gz" \
    "$dest/$goose.tar.gz" 8bcda537278794b9d133512889b7272eed0ae649f2f3053108d88e77cc606919
  tar -xf "$dest/$goose.tar.gz" -C "$dest"
}

install_wtime() {
  local dir="$1/wtime-$wtime_version" tag="v$wtime_version"
  mkdir -p "$dir"
  fetch "https://github.com/mewhhaha/wtime/releases/download/$tag/wtime-aot-$tag-x86_64-unknown-linux-gnu.tar.gz" \
    "$dir/compiler.tar.gz" 71a7e16b3b56f48be626870247d0a4ecaf9cfe71d38976313beba6fc23e976ac
  tar -xzf "$dir/compiler.tar.gz" -C "$dir" wtime-aot
  echo "68c5f3fdcb01477c87a5e1bacd6bdd59c0909bebd94201a5b20abf205a0f14b5  $dir/wtime-aot" | sha256sum --check --
}
