# Combined roadmap checks, 2026-12-30

**Keep the builds private.** This local integration run checks whether the
four stacks work together. See the [candidate assessment](2026-12-30-linux-rc.md)
for the release decision on the separately frozen revision.

## Source under test

The four tested tips share base [`59d0ffaefa0c2dca9bcd3d4b03696393e320c284`](https://github.com/frangonf/potty/commit/59d0ffaefa0c2dca9bcd3d4b03696393e320c284).
All 24 merge orders produced the same Git tree,
`50fa5520146ce56b1ff8c35c84a7b810db4bf109`. The local merge commit was
`3cdd2fef1db6de29def08977302fddf0ad4b0ee6`. To reproduce the source, merge these four
commits into a disposable branch from that base and compare
`git rev-parse HEAD^{tree}` with the tree above. The commit
ID depends on the order, author, timestamps and merge messages.

| Review stack                                        | Last PR tested                                     | Tip commit                                                                                                                      |
| --------------------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| [#215](https://github.com/frangonf/potty/stack/215) | [#258](https://github.com/frangonf/potty/pull/258) | [`a32a05c2037558066f97be46f5561d890a869ca9`](https://github.com/frangonf/potty/commit/a32a05c2037558066f97be46f5561d890a869ca9) |
| [#222](https://github.com/frangonf/potty/stack/222) | [#253](https://github.com/frangonf/potty/pull/253) | [`6276d471a11ebac8aaeaa16f3c4594ee5607d33c`](https://github.com/frangonf/potty/commit/6276d471a11ebac8aaeaa16f3c4594ee5607d33c) |
| [#227](https://github.com/frangonf/potty/stack/227) | [#254](https://github.com/frangonf/potty/pull/254) | [`c8057a134439ab6a26514e4f258918e291477519`](https://github.com/frangonf/potty/commit/c8057a134439ab6a26514e4f258918e291477519) |
| [#234](https://github.com/frangonf/potty/stack/234) | [#255](https://github.com/frangonf/potty/pull/255) | [`5cbfe707c30776b68c31f80f780c41986f062adf`](https://github.com/frangonf/potty/commit/5cbfe707c30776b68c31f80f780c41986f062adf) |

CI ran on the individual pull requests. The combined Git tree was tested
locally on Linux x64 using the same machine and tool versions as the
candidate. Test fixtures used synthetic files, fresh profiles, foreground
managers and loopback. Keep the two sets of measurements separate.
Repeat this check if the stack contents change.

## Automated checks

- The development tool checks, project checks, workflow policy and
  PTY and engine probes passed. `pnpm check` included the workspace
  build, license review and SDK types. The verifier passed its separate
  type check and nine tests.
- `pnpm coverage` passed 614 tests. Across the emitted Node surface,
  it reported 70.47% of lines, 89.08% of branches and 85.85% of functions.
  Browser-only modules can be unexecuted in this report.
- At scale 100 with seed `20261230`, 26 Node properties had a combined
  budget of 204,800 cases, including the scheduled examples. All 44 tests
  in the generated suites passed. Two Chromium tabs also completed 800
  generated IndexedDB traces plus fixed migration and corruption checks.
  The tests in [#258](https://github.com/frangonf/potty/pull/258) cover the lost revision exposed by changing a
  saved record's version field.
- In eight Stryker groups, the tests killed 2,990 of 3,049
  mutants (98.06%). 46 survived and 13 timed out.
  No counted mutant lacked coverage. The per-file threshold uses actual
  kills. Timeouts contribute to the denominator only.

Every file below had 100% line coverage in the emitted Node modules.
Branch and function counts are percentages. These 17 files are selected
for mutation testing and do not stand in for the whole application.

| Source                                   | Branches | Functions | Killed | Survived | Timed out | Kill rate |
| ---------------------------------------- | -------- | --------- | ------ | -------- | --------- | --------- |
| `apps/web/src/client.ts`                 | 100.00   | 100.00    | 194    | 5        | 4         | 95.57%    |
| `apps/web/src/frames.ts`                 | 100.00   | 100.00    | 189    | 2        | 0         | 98.95%    |
| `apps/workspace/src/branch-tab.ts`       | 100.00   | 100.00    | 44     | 0        | 0         | 100.00%   |
| `packages/protocol/src/bundle.ts`        | 98.18    | 100.00    | 138    | 3        | 2         | 96.50%    |
| `packages/protocol/src/files.ts`         | 100.00   | 100.00    | 238    | 1        | 0         | 99.58%    |
| `packages/protocol/src/patch.ts`         | 100.00   | 100.00    | 98     | 0        | 0         | 100.00%   |
| `packages/protocol/src/screen-diff.ts`   | 100.00   | 100.00    | 138    | 6        | 2         | 94.52%    |
| `packages/protocol/src/wire.ts`          | 99.58    | 100.00    | 812    | 7        | 0         | 99.15%    |
| `packages/session/src/app-iroh.ts`       | 100.00   | 100.00    | 69     | 3        | 1         | 94.52%    |
| `packages/session/src/guest.ts`          | 100.00   | 95.00     | 348    | 9        | 1         | 97.21%    |
| `packages/session/src/pty.ts`            | 99.30    | 100.00    | 334    | 6        | 0         | 98.24%    |
| `packages/session/src/reduce.ts`         | 100.00   | 100.00    | 158    | 0        | 3         | 98.14%    |
| `packages/session/src/verified-bytes.ts` | 100.00   | 100.00    | 16     | 0        | 0         | 100.00%   |
| `packages/session/src/verify.ts`         | 100.00   | 100.00    | 24     | 0        | 0         | 100.00%   |
| `packages/session/src/withheld.ts`       | 100.00   | 100.00    | 79     | 0        | 0         | 100.00%   |
| `packages/sidecar/src/output.ts`         | 100.00   | 100.00    | 59     | 0        | 0         | 100.00%   |
| `packages/sidecar/src/transcript.ts`     | 100.00   | 100.00    | 52     | 4        | 0         | 92.86%    |

Reproduce these runs from the combined checkout after installing the
locked dependencies, pinned tools and Playwright's Chromium headless shell.

```sh
POTTY_TEST_SCALE=100 POTTY_TEST_SEED=20261230 pnpm test:fuzz
POTTY_TEST_SCALE=100 POTTY_TEST_SEED=20261230 pnpm test:fuzz:workspace
for group in reduction review frames pty output transcript bundles wire
do
  POTTY_MUTATION_TARGET="$group" pnpm test:mutation || exit 1
done
```

## Packages and clients

`pnpm bench:artifacts` and `pnpm bench:artifacts --desktop`
produced the following local archive digests under both 0022 and 0077.
The file counts describe the checked payloads. The extracted packages
ran without installing the desktop client.

| Archive           | Files | SHA-256                                                            |
| ----------------- | ----- | ------------------------------------------------------------------ |
| Linux CLI and web | 520   | `5382bc03d99c30af4a9b16deb8db442a82d270d81c92585af143cd4822f18f61` |
| Browser SDK       | 9     | `711cc710ddda8518aaa1435f3f2fa3461f2f21fa2bec1d9cf375aad10220c48f` |
| Linux desktop tar | 521   | `b3704981d3886a75b15fb1d6ea99c269bbda0038e8dff1e9ec7cfae544f90cd1` |
| Linux desktop deb | 521   | `3bac95e0e7579b9f718922d80855d4d155a3ef2b5394462e282a4d8639d3bbdc` |

- The relocated CLI and web client, standalone SDK, simulated plugin,
  offline replay and desktop smoke build passed. The desktop ran in a
  virtual display. The clean shell reattached at the resized dimensions.
- The [frame check](../../docs/performance.md#browser-frame-costs)
  measured 3,955 bytes at p95 for a one-row update and 111,413 for a
  full snapshot. Redrawing the whole screen used 111,413 bytes with
  both transports. A V8 handoff trace covered 92.18% of
  `app.mjs`, 79.63% of `client.mjs`, 82.90% of `core.mjs`, 95.67% of
  `element.mjs` and 56.21% of `frames.mjs` by non-whitespace source
  positions. The figures describe just the handoff scenario.
- The comparison failed three times in fresh guests and the control
  passed. Browser review rejected altered evidence. A separate CLI
  rechecked the scripted change and its original failure. The browser,
  local CLI and simulated peer agreed on the sort after a dropped reply.
- Three selected-file saves took 71, 87 and 73 ms. Restores took
  824, 822 and 820 ms. The byte checks covered a historical fork, stale
  and aborted writes, corruption and deletion. With delayed worker
  replies, all 302 keyboard events arrived in order.
- The Markdown reader passed its offline replay, cancellation and reset
  checks. The two restored Chromium checkpoints returned their first
  command results in 72 and 57 ms. The largest saved checkpoint retained
  47.7 MiB and the peak renderer RSS sampled at the saves was 419.2 MiB.
  Treat VM state as private.
- The optional NetBird tests reused local Go/WASM assets from matching
  inputs. The packed adapter, workspace and private HTTP, DNS, UDP and
  ICMP fixtures passed. The fixture intercepted the control connection.
  No live network enrollment took place.

## Terminal under load

The separate accelerated check counted 8,520 keys,
284 resizes and 17,327 consumed send replies.
The profiled run observed 8,520 keys and consumed
17,327 send replies. Three automated handoff runs each
transferred one shell ten times. The longest transfer took
1363 ms. No unexpected keys or browser
errors appeared. The duplicate-key control failed as intended.

The decoded idle p95 was 33.09 ms and busy p95 was 33.22 ms. All 20 reattachments succeeded, with p95 0.219 ms. Run 1 had output p95 values of 24.20, 24.20 and 23.80 ms. Run 2 had output p95 values of 24.00, 24.30 and 23.90 ms.

The ordinary launcher ran the same three-cycle, 600-second profile
twice. Both runs used the [candidate budgets](../../docs/performance.md#proposed-10-budgets).
Output frames belong to a second shell consumed by the runner. Typing
and resizing continued on the interactive shell through recovery.

| Run        | Seconds | Keys  | Resizes | Keys/min | Output frames/min | Highest output p95 (ms) | Median load | Peak load |
| ---------- | ------- | ----- | ------- | -------- | ----------------- | ----------------------- | ----------- | --------- |
| standard 1 | 4216.9  | 8,405 | 280     | 119.59   | 1830.6            | 24.20                   | 0.27        | 0.85      |
| standard 2 | 4217.1  | 8,405 | 280     | 119.59   | 1830.8            | 24.30                   | 0.27        | 1.10      |

Browser and renderer columns 1 to 3 contain median RSS over the final
minute of each recovery, in MiB. Changes compare recovery 3 with
recovery 1. Only the summed browser group has a Chromium growth limit.

| Run        | Browser 1 | Browser 2 | Browser 3 | Change | Limit | Renderer 1 | Renderer 2 | Renderer 3 | Change | Flags   |
| ---------- | --------- | --------- | --------- | ------ | ----- | ---------- | ---------- | ---------- | ------ | ------- |
| standard 1 | 500.34    | 535.28    | 570.52    | 70.18  | 50.03 | 200.55     | 236.14     | 270.70     | 70.14  | browser |
| standard 2 | 501.11    | 537.14    | 572.07    | 70.96  | 50.11 | 202.41     | 237.49     | 271.63     | 69.22  | browser |

Remaining RSS changes in MiB follow. Chromium subgroups are part of
the browser total. Shared pages can be counted more than once.

| Run        | Chromium main | GPU  | Other Chromium | Runner | Manager | Interactive worker | Output worker |
| ---------- | ------------- | ---- | -------------- | ------ | ------- | ------------------ | ------------- |
| standard 1 | 0.00          | 0.26 | 0.06           | 2.53   | 0.23    | 2.14               | 0.67          |
| standard 2 | -0.02         | 1.83 | 0.00           | -1.27  | 2.26    | 1.50               | -0.85         |

The first and last control samples and the peak across all phases
are in MiB. The change and investigation limit use the recovery
medians described above.

| Run | Process            | Idle start | Idle end | Peak  | Recovery change | Limit |
| --- | ------------------ | ---------- | -------- | ----- | --------------- | ----- |
| 1   | Browser            | 381.0      | 466.6    | 575.3 | 70.2            | 50.0  |
| 1   | Runner             | 167.2      | 155.7    | 213.7 | 2.5             | 16.9  |
| 1   | Manager            | 66.3       | 73.7     | 146.4 | 0.2             | 16.0  |
| 1   | Interactive worker | 85.6       | 93.4     | 97.9  | 2.1             | 16.0  |
| 1   | Output worker      | 82.2       | 77.8     | 124.2 | 0.7             | 16.0  |
| 2   | Browser            | 384.0      | 467.9    | 576.7 | 71.0            | 50.1  |
| 2   | Runner             | 165.1      | 152.4    | 213.9 | -1.3            | 16.8  |
| 2   | Manager            | 67.0       | 74.3     | 148.7 | 2.3             | 16.0  |
| 2   | Interactive worker | 86.2       | 93.3     | 97.2  | 1.5             | 16.0  |
| 2   | Output worker      | 82.8       | 79.1     | 123.8 | -0.9            | 16.0  |

Both ordinary runs maintained shell identity and confirmed every
reply, resize and final output marker. No browser errors occurred.
The [host budgets](../../docs/performance.md#proposed-10-budgets)
flagged the browser in both runs. Recovery growth was 70.18 and
70.96 MiB. The [candidate recording experiment](2026-12-30-linux-rc.md#isolate-browser-recording)
found the same pattern on the separate candidate. Its measurements
do not replace these two flagged runs.

## Experiments

The integrated JavaScript used two pinned Linux images, an offline
Cargo cache and previously built Rust fixtures after checking their source
against [the preview tip](https://github.com/frangonf/potty/pull/255).
These were local experiments on a shared machine.

- **Branch startup.** At a simulated 50 Mbit/s, three fresh profiles
  transferred 32.72 MiB each for Node and 29.01 MiB each for FastAPI.
  The Node page showed data after 7.964, 7.948 and 7.948 seconds.
  FastAPI took 15.533, 16.518 and 16.016 seconds. All three Node runs
  met the 10-second target. All three FastAPI runs missed it.
  With the Python image already in memory, the offline command took
  10.938 seconds, including 7.106 seconds in FastAPI imports.
- **Regressions.** The Field notes test compared a 200-character note
  and independent resets. Dispatch exposed a mislabeled exit-7 job.
  Its offline HTML matched the earlier review byte for byte. The read-only
  dashboard recovered exit 7 after shutdown.
- **Local peer sharing.** Three runs checked a single guest port over
  Iroh. The API p95s were 46, 46 and 49 ms, all within the target of
  under 50 ms. Stopping the publisher interrupted both streams
  in 27 to 35 ms. A receiver disconnected in 53 to 62 ms. Abrupt loss of
  the publisher took 7.533 to 7.536 seconds to register. The separate guest
  transfer test checked slow concurrent downloads, matching digests, peer
  and port denial and teardown. Real network timings remain unknown.

## External SDK integration

The [SDK stack](https://github.com/frangonf/potty/stack/277) depends on [#253](https://github.com/frangonf/potty/pull/253).
The [tip tested here](https://github.com/frangonf/potty/pull/269) was
[`e487e0665372633a3e0dee05e647c4d8a9f08336`](https://github.com/frangonf/potty/commit/e487e0665372633a3e0dee05e647c4d8a9f08336).
Substituting this commit for #253 in the four-way check produced the
same tree in all 24 orders, `e5f40b78b86bb788cd6c3cc7cc013a379fabcb40`.
The local checkout was `8b1cfc2bc315a3709a309ef13b0d0c028b242f35`.
The long browser runs and package digests above apply to the earlier
tree without the SDK addition. Later [guest soak](https://github.com/frangonf/potty/pull/271)
and [concurrency checks](https://github.com/frangonf/potty/pull/272) are separate measurements.

| Check                    | SDK tip alone | SDK with the four stacks |
| ------------------------ | ------------- | ------------------------ |
| Tests in `pnpm coverage` | 587           | 714                      |
| Emitted Node lines       | 72.25%        | 71.77%                   |
| Branches                 | 88.05%        | 90.22%                   |
| Functions                | 85.71%        | 87.09%                   |

Both builds passed the project checks, workflow policy, PTY probes,
`pnpm bench:sdk-shell` and `pnpm bench:clients`. The
combined run repeated the generated suites with the seed and scale
above. All 54 Node tests in those suites passed. The budget for 27
properties was 230,400 cases. Chromium completed 800 two-tab traces.

All 21 mutation targets on this tree had 100% measured line coverage.
The tests killed 3,765 of 3,852 mutants (97.74%).
68 survived, 19 timed out and none lacked coverage. The lowest
file kill rate was 92.86%. The four new session modules account
for 706 kills out of 730 (96.71%).

| Session source      | Killed | Survived | Timed out | Kill rate |
| ------------------- | ------ | -------- | --------- | --------- |
| `terminal.ts`       | 150    | 2        | 1         | 98.04%    |
| `command-shell.ts`  | 270    | 15       | 0         | 94.74%    |
| `command-stream.ts` | 171    | 0        | 3         | 98.28%    |
| `command-pty.ts`    | 115    | 3        | 0         | 97.46%    |

The [TypeScript consumer](https://github.com/frangonf/potty/tree/e487e0665372633a3e0dee05e647c4d8a9f08336/examples/sdk-shell)
built from packed archives outside the repository. It checked the
host-only import independently and installed the offline guest assets
through the public entry point. At 1,280 and 360 CSS pixels, Chromium
preserved the shell ID, working directory and variable while the DOM
renderer and React panel traded views of a running PTY. The checks
covered multiline input, interruption, failure, unknown completion,
large UTF-8 output, background writers, interactive resizing in
`top` and `vi`, delayed input and worker shutdown.

The [migration guide](https://github.com/frangonf/potty/blob/e487e0665372633a3e0dee05e647c4d8a9f08336/docs/external-sdk.md)
explains the limits. Shell status is a display hint. For a managed job,
read the outcome from the manager. Opt-in text covers a PTY interval
and cannot prove which process wrote it. Exiting the outer shell discards
this guest. The external application migration, physical mobile input and
live SSH remain unverified.

These checks cover the synthetic scenarios only. The [roadmap](../../ROADMAP.md)
lists the human, hardware, live integration and distribution decisions
that remain open.
