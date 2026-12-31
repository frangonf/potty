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

**Replay scenario** restarts two independent guests at 56 columns by
14 rows. It waits for the first job on both sides, then presses Down,
Down and Up. The next key waits for a fresh frame at the expected selection
in each guest. The first change appears at step 1 on row 8. Both builds
show exit 7. Only the baseline labels it **Passed**. The third job agrees,
then moving back confirms the change. Each guest gets 256 MiB.

Expand each checkpoint to locate changes in text, width or style. For the
first visible cell whose style differs, the review lists its row, column
and changed colors or attributes. The comparison also checks cursor
visibility and position, terminal modes and dimensions. The live views
return to the current pane sizes after replay.
Keep each pane at least 32 columns wide and 12 rows high. **Save review**
downloads a script-free HTML comparison with both build hashes. Check the
visible screen contents before sharing. The file includes all four pairs
of screens, excluding concealed text and command metadata.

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
Start with `dispatch-review.html` in an offline browser. Expand each
step to see how the two screens diverged. This part requires no build,
server or guest. `dispatch.png` is a single frame from the same scenario.
Both variants come from the same checkout, with
the baseline compiled using `legacy-report`. This is a fixed regression
fixture. The artifact contains no Linux image, host runtime or server.

To try your own input on the live pair, only run binaries from a revision
you trust. After downloading and extracting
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
