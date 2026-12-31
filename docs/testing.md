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

The [graphics checks](terminal-graphics.md#reproduce-the-checks) include
split transfers, private media, image bounds, animation, canvas compositing,
screen changes and keyboard and pointer replies. The optional Linux checks
use local builds of tg and PixelGUI inside disposable namespaces.

## Optional integrations

Use the [Rust toolchain](development.md#optional-tools) and the Chromium
setup above for the terminal checks. No cloud account is required.

- **Iroh.** Use the [WASM toolchain](../examples/iroh/README.md) and run
  `pnpm bench:iroh`. Three isolated browser guests check authorized file
  transfer, denied access and teardown against a real loopback relay.
- **Runnable PRs.** The [review workflow](../.github/workflows/reviews.yml)
  runs on standalone PRs and stack tips. Run each lane in a separate
  checkout or run them in sequence on Linux x64. With the locked tools,
  dependencies and Chromium installed, use `sh testbench/reviews.sh browser`
  for a published fixture, app, shell edits, independent forks, cancellation,
  responsive layouts and three-service compatibility. Replace `browser` with
  `sdk` for packed consumers, real Vite, service workers and composition,
  `network` for loopback pairing and authenticated synthetic HTTPS, or
  `graphics` for the experimental SDL and Qt guest. Run `probe` separately
  on a sandbox-capable Chromium host for CLI artifacts and an offline
  startup report. The Iroh job exercises live sharing on a local relay.
  These tests never join a real private network or upload a review to a
  public service. See the
  [review workspace](../apps/review/) for interactive instructions.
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
  To check all 120 combinations of exit codes and output mismatches
  without launching a guest, run `pnpm build:runtime` followed by
  `node --test testbench/withheld.test.ts`. The
  [mutation group configuration](https://github.com/frangonf/potty/pull/246)
  adds these cases to `POTTY_MUTATION_TARGET=reduction pnpm test:mutation`
  once both stacks are integrated.
- **Packaging.** Check [static assets](../services/preview/README.md#check-packaging)
  and Worker configurations separately. The verifier dry run also builds
  a Docker image. A dry run does not exercise a deployed service.

In local testing with Wrangler 4.177.0, the static app and simulated R2
worked. The Worker timed out before the verifier container started.
The image and file shim ran separately through a local Docker adapter.
The full Worker-to-container path and live deployment remain unverified.

## Runnable reviews

Use Linux x64, the locked toolchain, test browsers and the
[synthetic fixtures](specs/reviews.md#delivery-status). Each command
builds the SDK. Run one at a time in each checkout. They share generated
assets, and the browser suite replaces the marked demo build.

```sh
sh testbench/reviews.sh sdk
sh testbench/reviews.sh browser
sh testbench/reviews.sh network
sh testbench/reviews.sh engines
sh testbench/reviews.sh graphics
sh testbench/reviews.sh probe
```

The SDK suite installs packed consumers, including a plain editor and
React. The browser suite tests the workspace and workload examples.
Network tests use synthetic peers, certificates and loopback listeners.
The engines suite checks Chromium, Firefox and WPE WebKit for Linux.
Graphics builds independent guest images. The [startup probe](review-probe.md)
requires Chromium's process sandbox. Keep that check on a compatible
runner.

See [Iroh](review-peer.md) and [the NetBird relay](review-netbird-relay.md)
for additional builds. Use [the performance harness](review-performance.md)
on an otherwise quiet host. [Generated review tests](review-properties.md)
run independently of browser acceptance. Record image hashes, tool
versions and the revision when comparing results.

## Writing tests

Write new tests in TypeScript. Convert an existing JavaScript test when
changing its coverage or fixtures. Leave unrelated tests alone. Use
`.test.ts` in `testbench/` or `packages/sidecar/probes/`. Node runs the tests
directly, so use erasable TypeScript syntax. Import the emitted runtime
modules to exercise the JavaScript clients receive.

Run `pnpm typecheck` and `pnpm test`. For sidecar probes, also run
`pnpm bench` to check discovery and retained reports in fresh synthetic state.

## Generated tests and fuzzing

`pnpm test` runs each Node property with a fixed seed and a small case budget.
`pnpm test:fuzz` runs just the generated suites, including their regression
examples. Set `POTTY_TEST_SCALE` to an integer from 1 to 100 to multiply each
budget. A signed 32-bit `POTTY_TEST_SEED` overrides the individual seeds.

```sh
POTTY_TEST_SCALE=10 POTTY_TEST_SEED=27562758 pnpm test:fuzz
POTTY_TEST_SCALE=10 POTTY_TEST_SEED=27562758 pnpm test:fuzz:workspace
```

- **Wire and display.** Split UTF-8 and JSON frames at arbitrary byte
  boundaries. Check row updates against full screens, blocked writes against
  a queue model, and keyboard events against request validation. Compare
  sparse styled cells in both directions. Check cursor visibility, terminal
  modes and resizes independently of visible text.
- **Terminal streams.** Mix a corpus of display sequences with arbitrary
  bytes. Compare one-shot and chunked Ghostty screens and replies, check
  transcripts against strict decoding, and round-trip visible recordings.
- **Ownership and storage.** Race controllers and observers against a local
  manager with an inert echo worker. Exercise durable receipts in temporary
  SQLite databases. With [Chromium installed](#run-the-automated-checks), run
  `pnpm test:fuzz:workspace` for two tabs sharing an isolated IndexedDB
  database. Check concurrent saves, save versus delete, stale writes,
  aborted commits, forks and edits during a save. Fixed fixtures also check
  upgrading an older save, reading around a damaged revision and refusing
  writes to an inconsistent history. Both tabs use locally supplied modules.
  No guest or gateway starts. The full
  `pnpm bench:workspace` also exercises this model.
- **Offline cases.** Check canonical bytes, file limits, proposal scope and
  comparison results. Check that reduction keeps the original failing row and
  verifies it again within ten runs. Generated input stays in the test fixtures.
  Never send arbitrary bytes or generated scripts to a real shell.

The Mutation and generated tests workflow uses both commands on relevant
pull requests. Nightly runs at 04:17 UTC and manual runs pick a fresh seed and
print the replay command before testing. This is bounded input generation
with shrinking. The corpus grows through reviewed regression examples.

### Reproduce a failure

First rerun the logged seed and scale on the same commit. To select a shrunk
case, use the seed and path from fast-check's failure output with just the
failing test. For example, replace the values and name below with the ones
from the failing run.

```sh
pnpm build:runtime
POTTY_TEST_SEED=27562758 POTTY_TEST_PATH=0 POTTY_TEST_SCALE=10 \
  node --test --test-name-pattern='the headless engine preserves' testbench/engine-properties.test.ts
```

A path belongs to one generator. Leave it unset for full suites. Check in
the smallest synthetic regression as a fast-check example or focused test.
Keep terminal data, saved files and personal paths out of CI artifacts.

## Mutation testing

Run `pnpm test:mutation` at the repository root for the wire protocol.
Choose another group with `POTTY_MUTATION_TARGET`.

```sh
for target in wire frames pty output transcript bundles reduction review environment; do
  POTTY_MUTATION_TARGET="$target" pnpm test:mutation || exit 1
done
```

| Group        | Code exercised                                               |
| ------------ | ------------------------------------------------------------ |
| `wire`       | Request, snapshot and framing validation                     |
| `frames`     | Web row updates and consumer isolation                       |
| `pty`        | Guest viewer control, input, launch, exit and history        |
| `output`     | Sidecar byte limits, backpressure, graphics and final writes |
| `transcript` | Streaming UTF-8, linear text and retained tails              |
| `bundles`    | Canonical bundles, work files and patch validation           |
| `reduction`  | Paired row reduction, repeatability and patch evidence       |
| `review`     | Sparse screen rows, styling, cursor, mode and grid changes   |

The `review` group also exercises paired previews and bounded guest assets.
The `environment` group covers [portable artifacts and service authorizations](review-properties.md).

A feature can extend a group by including a `testbench/*.mutations.json`
file with `group` (one name above), `mutate` (source paths) and `tests`
(in-process test file names under `testbench/`). Include the new paths
in the workflow trigger. Every registered source must independently clear
the same threshold. To list the exact files for a checkout, run

```sh
POTTY_MUTATION_TARGET=review node --input-type=module -e \
  "import config from './stryker.config.mjs'; console.log(config.mutate)"
```

Stryker builds the selected source with the production emitter in a temporary
directory. Each group must pass unmodified. Its focused command counts as one
test and needs no PTY, browser or network service. The workflow runs each
group independently on the same schedule as extended generation, on manual
dispatch and on pull requests affecting the selected modules or test setup.

Read the summary or inspect `coverage/mutation.json` for wire and
`coverage/mutation-<group>.json` for the other groups. Stryker counts timeouts
as detected. Each file also needs **at least 90% killed** among killed,
survived, timed out and uncovered mutants. A missing file or empty result
fails the check. Review survivors for observable changes and check timeouts
for stalls. Line, branch and function coverage from `pnpm coverage` remain
informational and cover the emitted Node test surface. Browser smoke runs
are separate.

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
