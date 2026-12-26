# Dispatch

This small Ratatui program displays three synthetic jobs. The default build
reads their exit codes. A second build with the `legacy-report` feature
demonstrates a regression that treats every finished job as successful.

From the repository root in the development shell, use the optional Rust
toolchain. The Nix expression pins the overlay, Rust compiler, formatter and
ARM64 musl standard library independently of the TypeScript build.

```sh
export PATH="$(nix-build --no-out-link nix/ratatui.nix)/bin:$PATH"
cargo test --locked --manifest-path examples/ratatui/Cargo.toml
cargo test --locked --manifest-path examples/ratatui/Cargo.toml --features legacy-report
cargo build --locked --manifest-path examples/ratatui/Cargo.toml
node testbench/ratatui-native.mjs examples/ratatui/target/debug/dispatch
cargo run --locked --manifest-path examples/ratatui/Cargo.toml
```

With a fresh Cargo environment the first build downloads the locked crates.
Choose the second job with the arrow keys or a mouse click. Exit 7 should
read **Failed**. Press **q** to quit. The example uses an ordinary terminal
and requires no Potty API or real project data.

## Browser Linux

After installing the JS dependencies and setting PATH as above, run
`pnpm build:preview` and `pnpm preview`. Open the printed loopback address
and choose **Start**. The guest verifies the bundled ARM64 binary against
the digest embedded in the page before launching it. Stop disposes the
guest. The page never opens a host terminal. Use `pnpm bench:preview`
with Playwright Chromium installed to check the interaction and a modified
download. Keep the output local until you have prepared the distribution
notices and corresponding source described in [THIRD_PARTY.md](../../THIRD_PARTY.md).
