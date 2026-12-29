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
**k/j** to select a job. **r** refreshes the current view and keeps the selected
session if it still exists. **q** exits from the list or receipt view.
**Ctrl+C** also works during entry.

## Recover a result after the manager stops

Save the [receipt UUID](../../docs/platform.md#recover-a-submitted-job)
printed to stderr by `potty run --id auto` when you submit the job.
The session ID shown in the list identifies the process separately.
Only jobs submitted with `--id` have a durable receipt.

1. In the same project and state directory, press **s**. This works even
   when **r** shows an empty list after shutdown.
2. Type the lowercase receipt UUID or paste it without spaces or a newline.
   Bracketed paste replaces the entire entry. **Backspace** corrects an
   error, **Ctrl+U** clears the field and **Esc** cancels.
3. Press **Enter** to run `potty status UUID` once. Check the receipt,
   session and outcome. **r** repeats this lookup. **Esc** returns to the list.

If the lookup fails or the result is `unknown`, investigate the effects of
the command before retrying. The dashboard never resubmits the job.

You can also open a saved receipt directly.

```sh
cargo run --locked --manifest-path apps/tui/Cargo.toml -- RECEIPT_UUID
```

## Verify the dashboard

Run the fixture and headless rendering tests with
`cargo test --locked --manifest-path apps/tui/Cargo.toml`. No project
manager or credentials are required. To check the CLI connection, build the
runtime as above and run the following. This starts a disposable clean manager,
runs a synthetic job once and stops the manager while the dashboard is open.
The test recovers exit code 7 in that view and a fresh one, checks missing
and unknown results, and verifies that the dashboard made only read-only
queries and left the manager stopped.

```sh
cargo build --locked --manifest-path apps/tui/Cargo.toml
node testbench/dashboard.ts apps/tui/target/debug/potty-tui
```
