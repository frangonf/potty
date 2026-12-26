#!/bin/sh
set -eu
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$PWD/dist/ratatui-build}"
export CARGO_TARGET_AARCH64_UNKNOWN_LINUX_MUSL_LINKER=rust-lld
target=aarch64-unknown-linux-musl
cargo build --manifest-path examples/ratatui/Cargo.toml --release --target "$target" --locked
node packaging/preview.mjs "$CARGO_TARGET_DIR/$target/release/dispatch"
