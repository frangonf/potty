# Potty roadmap

**Now · `1.0.0-rc.x` convergence.** Potty is a private `1.0.0-rc.x` candidate.
All previously separate 1.x and 2.0 tracks are collapsed into this single 1.0
pre-release series. The core promise stays first: a developer can leave a
running shell, return from another client and trust its state and results.
Alongside that baseline, the same `1.0.0-rc.x` track validates reproducible
failure bundles, persistent browser workspaces, human-gated agent review,
cross-device terminal continuity and portable target runs.

## `1.0.0-rc.x` workstreams

1.0 (`1.0.0-rc.x`) is the only active release track. Earlier version buckets
(1.1 through 2.0) are now ordered workstreams inside 1.0 without dates or
compatibility promises. The private prototype already supports
[offline shell checks and reviewed patches](docs/filter.md),
[browser file saves and forks](docs/specs/browser-workspaces.md#try-it-locally)
and [portable sort runs](docs/targets.md). These workstreams still need
product validation. [CI can reproduce a synthetic failure](docs/case-cli.md)
and compare its verification result with the browser. The remote sort peer
is independent of terminal handoff.

The [Ratatui comparison](examples/ratatui/README.md),
[branch preview](examples/branch/README.md) and [job dashboard](apps/tui/README.md)
are working prototypes on `main`. Try the Ratatui comparison with a real UI
change and measure whether a reviewer can find the regression faster than
with a screenshot. For the branch preview, reduce the ~65 MiB first-visit
download (14.9 s at 50 Mbit/s against a 5 to 10 s target) before adding more
fixtures; reset (75 to 96 ms), API p95 latency (23 to 28 ms) and cross-origin
isolation already pass in Chromium. For the dashboard, check whether a
developer can recover a job outcome after the manager stops.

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
The [December acceptance report](reports/acceptance/2026-12-17-platform-freeze.md)
records earlier results. Repeat the required checks for the selected build.

1. **Measure under load.** Repeat the [soak test](docs/soak.md) on an idle
   target and isolate any recurring memory growth by component
   [#72](https://github.com/frangonf/potty/issues/72). Verify CLI and browser
   handoff, observer restrictions, job results, capture and replay.
2. **Check the installed clients.** Exercise the production Linux window
   on a real display [#74](https://github.com/frangonf/potty/issues/74)
   and physical input, composition, clipboard and accessibility in the
   approved synthetic vault [#76](https://github.com/frangonf/potty/issues/76).
3. **Prove recovery and access.** Test persistent sessions and crashes
   only on an approved isolated machine [#75](https://github.com/frangonf/potty/issues/75).
   Verify an independent SDK consumer and live SSH on an approved host.
   Require policy, exit and cleanup evidence for any build offering NetBird
   [#73](https://github.com/frangonf/potty/issues/73).
4. **Decide per target.** Verify clean install, upgrade, rollback, removal
   and [distribution obligations](THIRD_PARTY.md#before-distributing-builds)
   under [#76](https://github.com/frangonf/potty/issues/76). Link a sanitized
   [acceptance report](reports/acceptance/) in #146. Ship only a verified
   scope, narrow it explicitly or hold the target. Missing required evidence
   keeps that build private.

## `1.0.0-rc.x` validation order

Validate the remaining workstreams in sequence during the `1.0.0-rc.x` series.
Each workstream enters a shippable RC only after its linked check passes;
missing evidence narrows that RC instead of blocking already-verified targets.

- **First, a shareable failure.** Validate the existing [bundle preview](docs/specs/reproduction.md#try-the-prototype)
  [#147](https://github.com/frangonf/potty/issues/147) and the separate
  decision to run the fixed recipe [#148](https://github.com/frangonf/potty/issues/148).
  Compare the recipient's time and setup steps with written instructions.
  Expand beyond the fixture only if the recipient benefits.
- **Next, protect the original work.** Prove interrupted saves preserve
  the last complete revision [#149](https://github.com/frangonf/potty/issues/149).
  Use the fork to check an agent's patch independently
  [#150](https://github.com/frangonf/potty/issues/150). A forged success
  message or edited expectation must never pass verification.
- **Independently, test continuity.** Compare a two-device handoff with
  today's manual tunnel [#151](https://github.com/frangonf/potty/issues/151).
  Stop on duplicate input or ambiguous control. This depends on the remote
  manager staying alive. If a device cannot use SSH or requires repeated
  manual forwarding, document the problem and
  [compare Iroh for the same shell](docs/specs/terminal-continuity.md#optional-iroh-comparison).
  Keep [direct browser connections](docs/research/README.md#can-two-browser-tabs-on-different-devices-connect-directly)
  independent of terminal continuity.
- **Finally, test portability.** Try one workload across three targets
  [#152](https://github.com/frangonf/potty/issues/152). Require equal results,
  zero launches on incompatible targets and no duplicate run after a lost reply.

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
  recheck `unkernel.wasm` download and memory budgets (including the branch
  preview's ~65 MiB first-visit download) and update the GPL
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

| Capability                                    | Built on                                                                                              | What it unlocks                                                                                                                                    | Experiment                                                                                                                       |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| **Ephemeral full-stack branch previews**      | [Branch preview](examples/branch/README.md), Unkernel (dual-ISA `x86_64`/`arm64`, `forkDisks`)        | Hono/React/SQLite prototype on `main`; next: cut ~65 MiB cold download, then add cookies, WebSockets, forks and FastAPI/Postgres                   | [Full-stack branch preview](docs/research/README.md#can-a-ci-artifact-run-as-an-ephemeral-full-stack-branch-preview)             |
| **Interactive CLI/TUI PR previews and tests** | [Ratatui preview](examples/ratatui/README.md), scenario runner, screen diffs                          | Deterministic Ghostty VT regression checks in CI that publish clickable, side-by-side static failure previews with linked input                    | [Live TUI failure previews](docs/research/README.md#can-interactive-cli-and-tui-checks-emit-live-failure-previews)               |
| **Live shell branching and time travel**      | [Checkpoint probe](testbench/checkpoint.mjs), `forkDisks`, [OSC 133](docs/commands.md), case reducer  | Fork a live browser shell in ~300 ms for parallel debugging or agent attempts, scrub to earlier commands and reduce interactive failures           | [Command-boundary checkpoints](docs/research/README.md#can-command-boundary-checkpoints-support-time-travel-and-input-reduction) |
| **Verifiable agent runs with takeover**       | [Agent collaboration](docs/specs/agent-collaboration.md), withheld checks, receipts                   | Let agents test fixes inside forked offline guests while humans keep live takeover and verify patches against withheld checks                      | [Review agent work](docs/research/README.md#which-workflows-are-worth-building)                                                  |
| **Structured handoff and thin clients**       | [Terminal continuity](docs/specs/terminal-continuity.md), [OSC 133](docs/commands.md), row frames     | Inspect structured command history in read-only mode, transfer control cleanly and attach from low-bandwidth or mobile browsers                    | [Cross-device transport](docs/research/README.md#does-cross-device-access-need-a-new-transport)                                  |
| **Progressive trust-ladder execution**        | [Distributed execution](docs/specs/distributed-execution.md), digest-pinned manifests                 | Triage an untrusted PR or repro offline in a browser tab, then promote the exact manifest to a local host or remote verifier with matching digests | [Target portability](#100-rcx-validation-order)                                                                                  |
| **Executable runbooks and docs**              | Embeddable browser SDK, Obsidian adapter, offline guests                                              | Embed reviewed fixtures in Markdown, postmortems or Obsidian notes with an explicit Run action and zero host-shell access                          | [Run a Markdown example](docs/research/README.md#which-workflows-are-worth-building)                                             |
| **Serverless P2P branch and service sharing** | [Branch preview](examples/branch/README.md), [Iroh guest demo](examples/iroh/README.md), WebRTC study | Share one pinned guest HTTP preview port or terminal view between paired tabs or with a native host without a staging server                       | [Peer-shared branch preview](docs/research/README.md#can-paired-tabs-share-a-branch-preview-without-a-staging-server)            |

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
