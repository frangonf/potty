#!/bin/sh
set -eu
manifest=examples/iroh/Cargo.toml
target=wasm32-unknown-unknown
export CARGO_TARGET_DIR="$PWD/examples/iroh/target"
# Omit the builder's directory names from Rust panic locations in the web build.
remap="$(printf '%s\037%s' "--remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}=/cargo" "--remap-path-prefix=$PWD=/potty")"
# Use the freestanding compiler for ring even when devenv exports a native CC.
CC_wasm32_unknown_unknown=potty-wasm-clang CARGO_ENCODED_RUSTFLAGS="$remap" \
  cargo build --manifest-path "$manifest" --locked --target "$target" --release --lib
wasm-bindgen --target web --no-typescript --remove-name-section --out-dir dist/iroh/potty --out-name iroh \
  "$CARGO_TARGET_DIR/$target/release/potty_iroh.wasm"
if [ "${1:-}" = --lab ]; then
  cargo build --manifest-path "$manifest" --locked --bin potty-iroh-relay
fi
node packaging/iroh.mjs
