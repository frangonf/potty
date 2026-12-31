# Potty roadmap

**Keep `1.0.0-rc.x` private.** The first decision is whether a developer
can leave a shell, come back from another client and trust its state and
job results. The [Linux assessment](reports/acceptance/2026-12-30-linux-rc.md) records
the tested revision and what still blocks each target. All workstreams share
one release track. Their order sets priorities without promising separate
versions or compatibility.

## Runnable reviews

The [delivery plan and acceptance evidence](docs/specs/reviews.md)
track an independent product built on the private session SDK. Keep
the [embedding contracts](docs/review-sdk.md) usable without the
product. These milestones supplement the terminal release checks below.

- **P0.** [Run the PR workflow locally](docs/review-ci.md#try-the-complete-delivery-path-locally).
  Verify the published revision, start a disposable Linux guest, open an
  isolated application and inspect its services and terminal.
- **P1.** [Edit, compare, save and fork](apps/review/README.md).
  Measure startup on each target, keep live memory private and test
  explicit [local pairing](docs/review-connect.md).
- **P2.** Verify [service composition](docs/review-composition.md),
  [private access](docs/review-gateway.md) and [peer sharing](docs/review-peer.md)
  against synthetic services. Keep the [framebuffer, SDL, Qt and GTK
  demos](examples/graphics) optional. Production access and image
  distribution need separate review.

## `1.0.0-rc.x` workstreams

The following changes have separate review stacks based on the same
revision of `main`. Apply each stack from its base upward.
[Combined checks](reports/acceptance/2026-12-30-integration.md)
record the four exact tips, their merged tree and the Linux test results.
Rebuild the selected candidate after integration. Evidence from a
feature branch applies only to its tested revision.

| Priority | What to review                                                                                                                                                                                        | Next decision                                                                                                              |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| P0       | [Terminal and release checks](https://github.com/frangonf/potty/stack/222) cover input under load, read-only reattachment before taking control, portable run receipts and repeatable Linux archives. | Apply the [release criteria](#10-release-decision) to each target. Keep unverified builds private.                         |
| P0       | [Property, fuzz and mutation tests](https://github.com/frangonf/potty/stack/215) cover terminal streams, ownership, file history, receipts and reproduction.                                          | Replay failures with the recorded seed. Require tests to kill at least 90% of mutations in each selected module.           |
| P1       | [Offline reproduction and review](https://github.com/frangonf/potty/stack/227) cover CI evidence, independent patch verification, Markdown examples and in-memory checkpoints.                        | Compare the recipient experience with written instructions before widening the supported recipes.                          |
| P2       | [Browser and terminal experiments](https://github.com/frangonf/potty/stack/234) cover a smaller guest image, interactive comparisons, saved job outcomes, a second backend and local peer sharing.    | Check the latency budgets and measure whether a reviewer benefits. Keep the images local pending notice and source review. |

The [external SDK stack](https://github.com/frangonf/potty/stack/277)
builds on [#253](https://github.com/frangonf/potty/pull/253). It adds an
offline command shell, a shared terminal view, a guest asset installer
and [read-only CLI fixtures](https://github.com/frangonf/potty/pull/263).
Use the [packed consumer](https://github.com/frangonf/potty/pull/267) to
check custom and React renderers on one PTY after an upgrade. Keep
shell-reported status separate from a manager receipt. The first
external application migration remains a separate decision.

The [guest soak](https://github.com/frangonf/potty/pull/271) checks decoded
screens inside an offline Unkernel guest. The
[parallel runner](https://github.com/frangonf/potty/pull/272) can exercise
both backends and all recording settings together. Use concurrent runs
to find failures under contention. Keep release measurements separate.

The [bundle preview](docs/filter.md), [save and fork](docs/specs/browser-workspaces.md#try-it-locally)
and [scripted repair](docs/specs/agent-collaboration.md#try-the-scripted-repair)
have completed their first experiments in [#147](https://github.com/frangonf/potty/issues/147),
[#149](https://github.com/frangonf/potty/issues/149) and
[#150](https://github.com/frangonf/potty/issues/150). Repeat all three checks on the
selected release build.

Cloudflare is optional. The [static preview](services/preview/README.md),
[private case exchange](services/cases/README.md) and [filter verifier](services/verifier/README.md)
can be evaluated separately. [Local checks](docs/testing.md#optional-integrations)
leave live storage, container isolation, cleanup and cost unverified.
These experiments do not gate the core terminal RC decision.

| Workstream                                                                | Demonstration                                                                                               | Depends on                                                 | Tracking                                                                                                                                                    |
| ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [**Trustworthy terminal**](https://github.com/frangonf/potty/milestone/1) | [Hand off a shell and verify recovery on an installed build](docs/platform.md#acceptance)                   | [Release evidence](#10-release-decision)                   | [#72](https://github.com/frangonf/potty/issues/72)–[#76](https://github.com/frangonf/potty/issues/76), [#146](https://github.com/frangonf/potty/issues/146) |
| [**Reproducible execution**](docs/specs/reproduction.md)                  | [Reproduce a failed check in three fresh offline guests](docs/specs/reproduction.md)                        | Trustworthy terminal job results                           | [#147](https://github.com/frangonf/potty/issues/147), [#148](https://github.com/frangonf/potty/issues/148)                                                  |
| [**Persistent browser workspaces**](docs/specs/browser-workspaces.md)     | [Restore selected files after reload and edit a fork independently](docs/specs/browser-workspaces.md)       | Reproducible execution file validation                     | [#149](https://github.com/frangonf/potty/issues/149)                                                                                                        |
| [**Agent collaboration**](docs/specs/agent-collaboration.md)              | [Take back control and verify a proposed fix in a fresh guest](docs/specs/agent-collaboration.md)           | Reproducible execution checks and browser workspace forks  | [#150](https://github.com/frangonf/potty/issues/150)                                                                                                        |
| [**Terminal continuity**](docs/specs/terminal-continuity.md)              | [Transfer the same live shell between two devices ten times](docs/specs/terminal-continuity.md)             | Trustworthy terminal recovery and SSH                      | [#151](https://github.com/frangonf/potty/issues/151)                                                                                                        |
| [**Distributed execution**](docs/specs/distributed-execution.md)          | [Compare one workload on compatible local, browser and remote targets](docs/specs/distributed-execution.md) | Reproducible inputs, workspace restore and remote identity | [#152](https://github.com/frangonf/potty/issues/152)                                                                                                        |

## 1.0 release decision

Start with [#146](https://github.com/frangonf/potty/issues/146). Name the
target builds and freeze the revision, checksums and
[measurement budgets](docs/performance.md#proposed-10-budgets) before testing.
The [acceptance index](reports/acceptance/) separates historical results
from this run. Repeat the required checks for the selected build.

1. **Measure under load.** Both Linux runs received every reply. Browser
   memory grew by 69 to 71 MiB between recoveries. The
   [recording controls](reports/acceptance/2026-12-30-linux-rc.md#isolate-browser-recording)
   and [blank page](reports/acceptance/2026-12-30-linux-rc.md#blank-page-control)
   implicated DevTools. The unrecorded terminal stayed within budget on
   this machine. Repeat the [soak test](docs/soak.md) on an idle target
   before deciding [#72](https://github.com/frangonf/potty/issues/72).
   Verify CLI and browser handoff, observer restrictions, job results,
   capture and replay.
2. **Check the installed clients.** Exercise the production Linux window
   on a real display [#74](https://github.com/frangonf/potty/issues/74)
   and physical input, composition, clipboard and accessibility in the
   approved synthetic vault [#76](https://github.com/frangonf/potty/issues/76).
3. **Prove recovery and access.** Test persistent sessions and crashes
   only on an approved isolated machine [#75](https://github.com/frangonf/potty/issues/75).
   Retest an independent SDK consumer on the selected build. Check live
   SSH on an approved host.
   Require policy, exit and cleanup evidence for any build offering NetBird
   [#73](https://github.com/frangonf/potty/issues/73).
4. **Decide per target.** Verify clean install, upgrade, rollback, removal
   and [distribution obligations](THIRD_PARTY.md#before-distributing-builds)
   under [#76](https://github.com/frangonf/potty/issues/76). Link a sanitized
   [acceptance report](reports/acceptance/) in #146. Ship only a verified
   scope, narrow it explicitly or hold the target. Missing required evidence
   keeps that build private.

## `1.0.0-rc.x` validation order

Each workflow needs its own demonstration before it can enter the RC.

1. **Reproduce one failure.** [Inspect the case](docs/specs/reproduction.md#try-the-prototype)
   before consenting to a run. [CI and the browser](docs/case-cli.md) can
   compare results. The synthetic failure reproduced in three fresh guests
   and the control passed. The [capture checks](https://github.com/frangonf/potty/pull/254)
   track file reads as well as downloaded bytes. Use the
   [recipient kit](https://github.com/frangonf/potty/pull/224) to record
   actual time, steps and questions for both methods. Keep
   [#148](https://github.com/frangonf/potty/issues/148) open until a
   second developer completes the study.
2. **Protect the original.** Keep testing [selected-file history](docs/specs/browser-workspaces.md)
   through interrupted writes, quota failures, concurrent saves and forks.
   [Replay two-tab races](https://github.com/frangonf/potty/pull/256)
   between deletion and a new save on the same revision. Check the
   [history upgrade](https://github.com/frangonf/potty/pull/258)
   before replacing an older save.
   [Review the proposed change offline](https://github.com/frangonf/potty/pull/223).
   [Recheck the downloaded change](https://github.com/frangonf/potty/pull/241)
   in two fresh guests, one for the original failure and one for the fix. Use
   [held-out inputs](https://github.com/frangonf/potty/pull/228) to catch
   a patch that prints a memorized answer. Reject altered expectations and
   forged success. Preserve the original and let the user revoke control
   before any pending action runs.
3. **Prove continuity separately.** The [loopback exercise](docs/specs/terminal-continuity.md)
   alternates two isolated browser clients ten times. The
   [compact observer](docs/session-recovery.md) shows the remote identity
   and [shell-reported status](docs/commands.md) before control transfers.
   Wait for a fresh screen before typing. Repeat on two approved
   devices with the same live shell and individual SSH forwards under
   [#151](https://github.com/frangonf/potty/issues/151). Record manual steps
   and time to regain control. Stop on duplicate input or ambiguous control.
   [Compare Iroh](docs/specs/terminal-continuity.md#optional-iroh-comparison)
   for that shell only if the SSH baseline exposes a concrete problem.
   [Browser peer connections](docs/research/README.md#can-two-browser-tabs-on-different-devices-connect-directly)
   remain an independent experiment.
4. **Compare one portable run.** [Check the result](docs/targets.md) on a
   browser, local CLI and synthetic peer. The loopback peer exercises a lost
   reply, lookup by ID and zero launches on incompatible inputs. A
   [damaged local history](https://github.com/frangonf/potty/pull/240)
   blocks launch. Require fresh approval when the workload or destination
   changes. Deleting or restoring an older database can still lose
   the record of a run. Use an independently approved SSH target to finish
   [#152](https://github.com/frangonf/potty/issues/152). Require the same
   bundle, result and output digest with no automatic retry.

## Unkernel platform direction

Potty stays pinned to published [Unkernel](https://github.com/pithings/unkernel)
`0.3.0-261211-8c60aa6` while validating the current `1.0.0-rc.x` baseline.
Most upstream Unkernel development lives below Potty's layer and improves
browser guests without changing Potty's product boundary:

- **Adopt on the next published release (after budget and source checks):**
  upstream `main` (reviewed 2026-12-28) rebased onto Linux 7.4 and landed
  native dual-ISA execution (`x86_64`/`i386` alongside `arm64`,
  `pithings/unkernel#100`), in-memory copy-on-write snapshot disk forks
  (`snapshot({ forkDisks })`, `#128`), `offlineBackend()` (`#331`),
  `isPublicAddress()` (`#163`) and `writeGuestFile` (`#52`). Dual-ISA
  execution removes the ARM64-only cross-compilation constraint for CI branch
  previews, TUI previews and portable targets; `forkDisks` unlocks writable
  disk forks for in-memory checkpoints and preview resets. Before bumping,
  recheck `unkernel.wasm` download and memory budgets (including the profiled
  Node preview's 32.72 MiB first transfer) and update the GPL
  source pins in [packaging/sources.mjs](packaging/sources.mjs) (Linux 7.4 and
  `busybox-static` `r35`, since `r32` was removed from Alpine's mirror).
- **Watch upstream prototypes for browser-preview leverage:** kernel-served
  WASI syscalls (`/dev/kwprog`, `#470`), SDK preview helpers (`servePreview`,
  `#376`), exported guest WebSocket support (`#172`), persistent copy-on-write
  disk branches (`#404`) and ASID caching (`#434`).
- **Keep Potty's own boundaries:** Potty continues to own authoritative
  Ghostty VT state, isolated-origin preview enforcement
  ([examples/branch/README.md](examples/branch/README.md),
  `apps/workspace/src/branch-sw.ts`, `packages/session/src/app.ts`) even if
  reusing `vm.fetch()`, `vm.connect()` or WebSocket shim patterns, file-based
  IndexedDB workspace revisions (kept separate from raw VM memory snapshots),
  the explicit vsock loopback model bridge in
  [packages/session/src/bridge.ts](packages/session/src/bridge.ts) (preferred
  over TLS MITM / `tlsIntercept`), dedicated-worker hosting (`worker: false`
  inside Potty's worker), and `@potty/unkernel-netbird` / Iroh networking.

## Candidate capabilities to explore

These explorations build on Potty's existing primitives—authoritative
Ghostty VT state, offline browser Linux, sub-second guest checkpoints,
human-gated agent control and explicit-trust peer networking. None of them
blocks the core `1.0.0-rc.x` terminal decision. Each requires a standalone
experiment in [research](docs/research/README.md) before entering an RC gate.

### What the experiments tell us

Start with the [local branch lab](examples/branch/README.md),
[Ratatui comparison](examples/ratatui/README.md) or
[job dashboard](apps/tui/README.md) on the relevant revision.
Record a comparison and a decision before expanding each experiment.

- **Branch startup.** The [Node fixture](https://github.com/frangonf/potty/pull/229)
  reduced the first transfer from 54.15 MiB to 32.72 MiB with
  [normalized disk images](https://github.com/frangonf/potty/pull/237).
  Across three [integration runs](reports/acceptance/2026-12-30-integration.md#experiments)
  at 50 Mbit/s, Node displayed data in 7.95 to 7.96 seconds.
  [FastAPI and SQLite](https://github.com/frangonf/potty/pull/232)
  needed 29.01 MiB and 15.53 to 16.52 seconds. An
  [offline Python probe](https://github.com/frangonf/potty/pull/244)
  took 10.94 seconds with the image already in memory, including
  7.11 seconds importing FastAPI. Recheck imports after a runtime
  change before adding a database or framework.
  Keep [cookie sessions](https://github.com/frangonf/potty/pull/247)
  unsupported. The guest misses browser cookies and ports can share them.
  Revisit WebSockets and writable disk forks on a compatible published build.
- **Review a regression.** The [Dispatch comparison](https://github.com/frangonf/potty/pull/230)
  identifies the first changed cells in a four-step scenario, including
  an exit-7 job mislabeled as passed. Compare diagnosis time against logs
  and screenshots using the [review protocol](docs/research/README.md#can-interactive-cli-and-tui-checks-emit-live-failure-previews).
  The [dashboard](https://github.com/frangonf/potty/pull/231) reads the
  saved result after clean manager shutdown. In the [Field notes comparison](https://github.com/frangonf/potty/pull/252)
  a synthetic PR rejected exactly 200 characters. Resetting the base left
  the candidate's SQLite data intact.
- **Branch an offline shell.** The [checkpoint probe](https://github.com/frangonf/potty/pull/226)
  kept three of ten in-memory snapshots, restored independent branches and
  reduced a failing sequence to two commands and two files. In five
  [Chromium worker runs](https://github.com/frangonf/potty/pull/249),
  resumed commands returned results in 34 to 46 ms. Retained bytes stayed
  below 48 MiB, while renderer RSS reached 512.9 MiB in one sample.
  Reject stale captures and keep VM memory out of shared cases.
  Follow the [checkpoint experiment](docs/research/README.md#can-command-boundary-checkpoints-support-time-travel-and-input-reduction).
- **Share a preview.** The [paired lab](https://github.com/frangonf/potty/pull/233)
  lets one publisher grant a receiver TCP access to guest port 3000,
  including writes, over a local Iroh relay. In three integration runs,
  stopping the publisher interrupted both streams in 27 to 35 ms.
  Disconnecting the receiver took 53 to 62 ms and
  [left the publisher running](https://github.com/frangonf/potty/pull/255).
  Abrupt publisher loss took 7.53 to 7.54 seconds. API p95 reached
  49 ms against a 50 ms target. Recheck this margin under load before
  trying other networks. Keep peer sharing independent of terminal control.
- **Run a document example.** The [Markdown experiment](https://github.com/frangonf/potty/pull/225)
  previews a literal sort example. Run only on an explicit click. Compare
  it with copying the steps before considering a native editor adapter.

## Scope and decisions

Opening a document or bundle must never run code. Keep the gateway on
loopback, host execution explicit and packages private. No public terminal
service, automatic agent approvals, arbitrary project imports or live process
migration are planned. Follow [testing safety](docs/testing-safety.md).

Use the [architecture](docs/architecture.md) for ownership boundaries and
the [original PRD](specs/PRD.md) for product history. Ephemeral branch
previews, executable Markdown, Obsidian workflows, embedded playgrounds
and direct browser P2P remain [experiments](docs/research/README.md).

At each demonstration, record what worked, the comparison, failures and a
decision to continue, narrow or stop in the linked issue. Update this page
and the affected spec when priorities or dependencies change. Close a
workstream or RC gate only after recording the decision and moving any
deferred work.
