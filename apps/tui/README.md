# Potty job dashboard

This optional native Ratatui client reads jobs from the current standalone
project via the matching Potty CLI. It never submits jobs, attaches to
sessions or reads transcripts. Use a trusted `potty` on PATH or set
`POTTY_CLI` to an absolute executable path.

From the [development shell](../../docs/development.md), run these commands
at the repository root in an interactive terminal.

```sh
export PATH="$(nix-build --no-out-link nix/ratatui.nix)/bin:$PATH"
pnpm build:runtime
export POTTY_CLI="$PWD/dist/runtime/apps/cli/potty.mjs"
cargo run --locked --manifest-path apps/tui/Cargo.toml
```

The list includes live tasks and up to 32 recent results. Use **↑/↓** or
**k/j** to select a job. **r** refreshes while keeping the selected session
ID if it still exists. **q** or **Esc** exits. A project with no active
manager shows an empty list.

Pass a [receipt UUID](../../docs/platform.md#recover-a-submitted-job) to
look up a durable result, even after it falls out of the list.

```sh
cargo run --locked --manifest-path apps/tui/Cargo.toml -- RECEIPT_UUID
```

Replace `RECEIPT_UUID` with the ID printed to stderr by `potty run --id auto`.
The session ID in the dashboard identifies the process separately. If the
receipt says `unknown`, investigate any side effects before retrying.

Run the fixture and headless rendering tests with
`cargo test --locked --manifest-path apps/tui/Cargo.toml`. No project
manager or credentials are required. To check the CLI connection, build the
runtime as above and run the following. This starts a disposable clean manager,
runs a synthetic job and checks a receipt again after the manager stops.

```sh
cargo build --locked --manifest-path apps/tui/Cargo.toml
node testbench/dashboard.mjs apps/tui/target/debug/potty-tui
```
