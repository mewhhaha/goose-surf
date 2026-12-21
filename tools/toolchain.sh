# Sourced by the build and compile-only probe. Use a separate cache for
# each release so switching branches never reuses a different archive.
goose_version=v2026.6-13
goose=goose-to-wasm-$goose_version-linux-x64
wtime_version=0.18.23
wtime_rev=7c2d436948eb71f42f795548b0f6448beab6fd44

fetch() {
  local url="$1" path="$2" digest="$3"
  if [[ ! -f "$path" ]]; then curl --fail --location --silent --show-error --retry 2 --output "$path" "$url"; fi
  printf '%s  %s\n' "$digest" "$path" | sha256sum --check --
}

install_goosew() {
  local dest="$1"
  mkdir -p "$dest"
  fetch "https://github.com/mewhhaha/goose-to-wasm/releases/download/$goose_version/$goose.tar.gz" \
    "$dest/$goose.tar.gz" 45a83e203fb17405bcb92fba7d3a70066d9185286fd5cd20a0077dd0d89ac7b2
  tar -xf "$dest/$goose.tar.gz" -C "$dest"
}

install_wtime() {
  local dir="$1/wtime-$wtime_version" tag="v$wtime_version"
  mkdir -p "$dir"
  fetch "https://github.com/mewhhaha/wtime/releases/download/$tag/wtime-aot-$tag-x86_64-unknown-linux-gnu.tar.gz" \
    "$dir/compiler.tar.gz" 1fe125ea6e6d151f931daab6f45920ae2d1c51509863e5ee94d25f9e22381d0d
  tar -xzf "$dir/compiler.tar.gz" -C "$dir" wtime-aot
  echo "68ee9e5e3c55ff2e6e926ed3c10071199042f95362f6cd7c87a6791b1abd4ba5  $dir/wtime-aot" | sha256sum --check --
}
