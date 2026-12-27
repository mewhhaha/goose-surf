# Sourced by the build and compile-only probe. Use a separate cache for
# each release so switching branches never reuses a different archive.
goose_version=v2026.6-35
goose=goose-to-wasm-$goose_version-linux-x64
wtime_version=0.18.59
wtime_rev=c118bd549944847a07dacbefd1b75d8fac87faef

fetch() {
  local url="$1" path="$2" digest="$3"
  if [[ ! -f "$path" ]]; then curl --fail --location --silent --show-error --retry 2 --output "$path" "$url"; fi
  printf '%s  %s\n' "$digest" "$path" | sha256sum --check --
}

install_goosew() {
  local dest="$1"
  mkdir -p "$dest"
  fetch "https://github.com/mewhhaha/goose-to-wasm/releases/download/$goose_version/$goose.tar.gz" \
    "$dest/$goose.tar.gz" 3031d5fd6b13976c18bf4c27ea1fca973a9f5c173fd15617305a548939081695
  tar -xf "$dest/$goose.tar.gz" -C "$dest"
}

install_wtime() {
  local dir="$1/wtime-$wtime_version" tag="v$wtime_version"
  mkdir -p "$dir"
  fetch "https://github.com/mewhhaha/wtime/releases/download/$tag/wtime-aot-$tag-x86_64-unknown-linux-gnu.tar.gz" \
    "$dir/compiler.tar.gz" c3d6761af1bf893e35b3472561c90de052fa955bb7d544d31615cef5c7e2bdec
  tar -xzf "$dir/compiler.tar.gz" -C "$dir" wtime-aot
  echo "717322b5263079a99b70220665b1c3c9ab478a17f5be992c0f1e738521657932  $dir/wtime-aot" | sha256sum --check --
}
