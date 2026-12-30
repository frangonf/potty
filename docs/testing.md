# Testing Potty

Read [testing safety](testing-safety.md) first. Use a disposable project,
synthetic data and a clean foreground shell. A clean shell still has your
account's filesystem permissions. Keep personal notes, account startup files
and production credentials out of fixtures. Record `git rev-parse HEAD` for
each checkout and use the same build throughout a test case.

## Run the automated checks

Install the [development tools](development.md#toolchain), then run these
commands from the repository root.

```sh
devenv test
devenv tasks run potty:check
devenv tasks run potty:bench
```

The tasks install locked dependencies. The [core testbench](testbench.md)
writes a fresh report under `.potty-dev/`. Enter `devenv shell` and run
`pnpm check` to include licenses, SDK types and the workspace build.

Both contract checks run in `pnpm check`. Run `pnpm typecheck` to compare
the protocol with the generated session types in `testbench/protocol.contract.ts`.
Run `pnpm check:sdk` to compile `testbench/contracts/sdk.ts` against all
public entry points in freshly packed tarballs. This uses a temporary consumer
outside the workspace and needs no browser or enrollment. For rejected calls,
explain the expected error on the `@ts-expect-error` line. The compiler fails
the check if a future change makes the call legal.

On macOS arm64 or Linux x64, set `CHROME` to a compatible Chromium executable
or run `pnpm exec playwright-core install --only-shell chromium`. Then run
`pnpm bench:clients`. It exercises the packaged plugin in a simulated host
with real PTYs, the browser workspace, SDK handoff and offline replay.
The [packed shell example](../examples/sdk-shell) runs in that suite.
Use `pnpm bench:sdk-shell` to run it separately. It unpacks both private
tarballs into a temporary project, compiles the consumer, copies its assets
through the public installer and runs Chromium at 1280 and 360 pixels.
Only the example and its worker assets can load. This checks an emulated
mobile viewport and touch input support. Hardware testing is separate.

The client suite also includes [sustained input checks](input-load.md) in smoke mode,
[handoffs between two browsers](session-recovery.md#automated-coverage) and the Linux
[private archive rehearsal](platform.md#rehearse-the-private-linux-archives).
It leaves the installed Obsidian application alone.

Run `pnpm bench:workspace` for the standalone browser workflow. It uses
a disposable Chromium context to export and re-run a comparison, check
the matching-files control, compare a sort digest, exercise saves across
reloads and verify fork independence. It also checks stale writers, quota
errors, aborted transactions and corrupt data. Use the same Chromium setup
as for the client suite.

## Optional integrations

Use the [Rust toolchain](development.md#optional-tools) and the Chromium
setup above for the terminal checks. No cloud account is required.

- **Iroh.** Use the [WASM toolchain](../examples/iroh/README.md) and run
  `pnpm bench:iroh`. Three isolated browser guests check authorized file
  transfer, denied access and teardown against a real loopback relay.
- **Branch preview.** Build the [guest base image](../examples/branch/README.md)
  and run `pnpm bench:branch`. A Potty tab and a preview tab on two origins
  check HTTP through the guest, three data resets, storage and network
  isolation, a stopped service worker, teardown and a modified bundle.
- **Ratatui comparison.** Run `pnpm bench:preview`. Two independent Linux
  guests should agree on exit 7 and differ on row 8. The baseline reports
  **Passed** and the candidate **Failed**. The test also checks linked and
  independent input, replay after resize, stop and a modified binary.
  [Native PTY instructions](../examples/ratatui/README.md) cover the same app.
- **Dashboard.** Follow the [dashboard checks](../apps/tui/README.md) to
  read a job in a temporary project and its receipt after manager shutdown.
- **Storage and verification.** The root test suite includes
  [in-memory R2 tests](../services/cases/README.md#check-locally) and
  [verifier tests](../services/verifier/README.md#local-checks). A hardcoded
  reply and an `awk` repair both pass the public case. Only the repair
  should pass the withheld input. These runs use offline Linux guests.
- **Packaging.** Check [static assets](../services/preview/README.md#check-packaging)
  and Worker configurations separately. The verifier dry run also builds
  a Docker image. A dry run does not exercise a deployed service.

In local testing with Wrangler 4.177.0, the static app and simulated R2
worked. The Worker timed out before the verifier container started.
The image and file shim ran separately through a local Docker adapter.
The full Worker-to-container path and live deployment remain unverified.

## Writing tests

Write new tests in TypeScript. Convert an existing JavaScript test when
changing its coverage or fixtures. Leave unrelated tests alone. Use
`.test.ts` in `testbench/` or `packages/sidecar/probes/`. Node runs the tests
directly, so use erasable TypeScript syntax. Import the emitted runtime
modules to exercise the JavaScript clients receive.

Run `pnpm typecheck` and `pnpm test`. For sidecar probes, also run
`pnpm bench` to check discovery and retained reports in fresh synthetic state.

Run `pnpm build:runtime && node --test testbench/*-properties.test.ts`
for the generated protocol and keyboard cases. Each fast-check property uses
a fixed seed. To replay a minimized failure, add the reported `path` alongside
the seed in that test and rerun it. Remove the path before committing and
keep a regression example for the failing input.

## Mutation testing

Run `pnpm test:mutation` at the repository root. Stryker instruments
`packages/protocol/src/wire.ts` in a temporary directory, builds it with
the production emitter and runs a focused Node test command for each
mutation. The initial unmodified behavior must pass. The command runner
reports this whole group as one test. No browser, PTY or network service
is needed.

Read the terminal summary or inspect `coverage/mutation.json`. A surviving
mutation means this group of tests still passed with that change active.
Check whether the change alters behavior before adding a regression test.
The minimum mutation score is 90% for this module. Run the suite separately
from `pnpm check`. The threshold applies to the mutation score only. Line,
branch and function coverage remain informational.

The Protocol mutation testing workflow runs nightly at 04:17 UTC, on
manual dispatch and on pull requests changing the measured wire module,
its focused tests, the workflow or the Stryker configuration. The job fails
if the baseline fails, no mutations finish or the score falls below 90%.
The summary still shows the results for a low score. Stryker counts timeouts
as detected. Check the timeout count and inspect the surviving changes
in the log before interpreting the score.

## Check the affected clients

- **Sessions.** Follow the [handoff procedure](platform.md#try-a-handoff).
  Check that the same shell and variables survive detach, observers cannot
  type or resize, and control changes only after release.
- **Job results.** Check [opt-in capture](specs/job-transcripts.md). For
  ShittyUI integration, rebuild with `pnpm build:sdk` and run
  `mise run test:project` in the sibling Shitty checkout with `CHROME` set.
  Verify the failed line reopens and the reader releases control. A gateway
  with `--allow-tasks` permits command execution. Keep it on loopback.
- **Networking.** Run `pnpm bench:netbird-packages` for the packaged consumer
  and follow the [synthetic browser checks](netbird.md#verify-the-browser-path).
  Keep [live tests](netbird.md#join-a-network) separate and use a disposable
  peer. Keep setup keys and gateway links private.
- **Installed clients.** Use the [platform criteria](platform.md#acceptance).
  Opening Obsidian requires explicit approval and a verified synthetic vault.
  App restart, crashes and persistence require an approved isolated environment.

Stop the affected test on data loss, unintended input, disclosure or a network
policy violation. Report suspected vulnerabilities [privately](../SECURITY.md).

## Record results

- **Pull request.** Record the tested commit, platform, steps, expected and
  observed behavior, and any skipped checks. For stacked changes, name the
  base PR and merge order. After a fix or base change, repeat affected checks.
- **[GitHub Issues](https://github.com/frangonf/potty/issues).** Track deferred
  tests and unresolved work here. Link the issue from the PR and describe
  what would resolve it.
- **[Milestone reports](../reports/acceptance/).** For a release candidate or
  significant acceptance round, copy the sanitized template in
  [reports/acceptance/README.md](../reports/acceptance/README.md) to a dated
  summary named `YYYY-MM-DD-<scope>.md`. Preserve earlier results as historical
  evidence.

Keep raw logs and measurements local in `.potty-dev/`. Omit personal details,
IP addresses, private paths, credentials and terminal contents from shared evidence.

## Continuous integration

The headless workflow runs the project checks, isolated probes and packaged
client suite on Ubuntu x64 and macOS ARM64. Linux also builds the production
desktop launcher and runs the WebKitGTK test window under Xvfb. The macOS
tests use a simulated Obsidian host. The required Linux
`Project checks` job rejects new high and critical dependency vulnerabilities
in all scopes. It compares PR commits with their base, and dispatched update
branches with the default branch. The latter covers Dependabot and Nix
updates created with the workflow token.

Run `pnpm coverage` to reproduce the separate Linux coverage job. It runs the
Node testbench and sidecar probes against the emitted JavaScript in
`dist/runtime/`, including modules the tests never load. The job summary
reports line, branch and function percentages without minimum thresholds.
See the job log for uncovered lines in the generated files. The report
excludes browser, desktop and live network runs.

The [Ratatui workflow](../.github/workflows/ratatui.yml) runs on relevant
pull requests and manual dispatch. The [seven-day artifact](../examples/ratatui/README.md#review-a-ci-run)
contains two variants built from the same checkout and a screenshot.
Linux project checks also install the verifier's own dependencies and
typecheck against the pinned Worker types.

The NetBird relay workflow runs at 03:37 UTC nightly, on manual dispatch and
on pull requests changing `devenv.lock`, the NetBird packages, session or
workspace sources, the relay lab or its build workflow. The monthly Nix update
also starts the relay check on its branch. The test builds two WASM peers
with the Go version from the lock and runs them with local management and
disposable Chromium profiles.
To reproduce it, run `pnpm bench:netbird-relay` in the development shell with
Chromium installed. No tenant credentials or live setup key are needed.
