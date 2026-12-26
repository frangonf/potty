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

**Replay scenario** restarts two independent guests and waits until each
build shows the first job. It then selects the second and waits for a new
frame on each side. Expect **Changed row 8**. Both builds show exit 7.
Only the baseline labels it **Passed**. The live comparison also checks
styles, cursor visibility, terminal modes and dimensions. Each guest gets
256 MiB. Keep each pane at least 32 columns wide and 12 rows high.

**Link input** mirrors key and mouse events. Each pane handles its own
size, focus and paste. Leaving this unchecked lets you explore separately.
Quitting either app ends the comparison.

To inspect two trusted Dispatch builds from other revisions, run
`pnpm build:sdk`, then `node packaging/preview.mjs BASELINE CANDIDATE`
with two local static ARM64 Linux executable paths, then `pnpm preview`.
The replay expects the same job labels and navigation. The SHA-256 values
in `dist/preview/builds.json` identify the compared bytes. Review the
original binaries independently before packaging or running them.

## Review a CI run

The Ratatui preview workflow uploads `dispatch-preview` for seven days.
Start with `dispatch.png`. Both variants come from the same checkout, with
the baseline compiled using `legacy-report`. This is a fixed regression
fixture. The artifact contains no Linux image, host runtime or server.

Only run binaries from a revision you trust. After downloading and extracting
the artifact to a separate directory, use a matching trusted checkout
and the JS development shell. Replace the first path.

```sh
pair=/path/to/dispatch-preview
(cd "$pair" && shasum -a 256 -c SHA256SUMS)
pnpm build:sdk
node packaging/preview.mjs "$pair/preview/before.bin" "$pair/preview/after.bin"
pnpm preview
```

The checksums detect corruption. Review the workflow and source before
trusting an artifact. Choose **Replay scenario** to reproduce the screenshot.
