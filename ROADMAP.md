# Potty roadmap

**Now · 1.0 acceptance.** Potty is a private test candidate. The first
promise is that a developer can leave a running shell, return from another
client and trust its state and results.

**Next · reproduce a failure.** Give another developer just the files and
instructions needed to rerun a failed check. If that works, the same inputs
can support a disposable workspace, a reviewable agent fix and a choice of
where to run the check.

## Milestones

1.0 is the active release milestone. Later versions describe proposed
priorities without dates or compatibility promises. The private prototype
already supports [offline shell checks and reviewed patches](docs/filter.md),
[browser file saves and forks](docs/specs/browser-workspaces.md#try-it-locally)
and [portable sort runs](docs/targets.md). These experiments still need
product validation. [CI can reproduce a synthetic failure](docs/case-cli.md)
and compare its verification result with the browser. The remote sort peer
is independent of terminal handoff.

The [Ratatui comparison](examples/ratatui/README.md) and [job dashboard](apps/tui/README.md)
are working prototypes. Try the comparison with a real UI change and measure
whether a reviewer can find the regression faster than with a screenshot.
For the dashboard, check whether a developer can recover a job outcome
after the manager stops.

Cloudflare is optional. The [static preview](services/preview/README.md),
[private case exchange](services/cases/README.md) and [filter verifier](services/verifier/README.md)
can be evaluated separately. [Local checks](docs/testing.md#optional-integrations)
leave live storage, container isolation, cleanup and cost unverified.
These experiments do not expand the 1.0 release scope.

| Milestone                                                                            | Demonstration                                                                                               | Depends on                               |
| ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| [1.0 · Trustworthy terminal](https://github.com/frangonf/potty/milestone/1)          | [Hand off a shell and verify recovery on an installed build](docs/platform.md#acceptance)                   | [Release evidence](#10-release-decision) |
| [1.1 · Reproducible execution](https://github.com/frangonf/potty/milestone/2)        | [Reproduce a failed check in three fresh offline guests](docs/specs/reproduction.md)                        | 1.0 job results                          |
| [1.2 · Persistent browser workspaces](https://github.com/frangonf/potty/milestone/3) | [Restore selected files after reload and edit a fork independently](docs/specs/browser-workspaces.md)       | 1.1 file validation                      |
| [1.3 · Agent collaboration](https://github.com/frangonf/potty/milestone/4)           | [Take back control and verify a proposed fix in a fresh guest](docs/specs/agent-collaboration.md)           | 1.1 checks and 1.2 forks                 |
| [1.4 · Terminal continuity](https://github.com/frangonf/potty/milestone/5)           | [Transfer the same live shell between two devices ten times](docs/specs/terminal-continuity.md)             | 1.0 recovery and SSH                     |
| [2.0 · Distributed execution](https://github.com/frangonf/potty/milestone/6)         | [Compare one workload on compatible local, browser and remote targets](docs/specs/distributed-execution.md) | 1.1 inputs, 1.2 restore and 1.4 identity |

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

## What to try after 1.0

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
  independent of 1.4.
- **Finally, test portability.** Try one workload across three targets
  [#152](https://github.com/frangonf/potty/issues/152). Require equal results,
  zero launches on incompatible targets and no duplicate run after a lost reply.

## Candidate capabilities to explore

These explorations build on Potty's existing primitives—authoritative
Ghostty VT state, offline browser Linux, sub-second guest checkpoints,
human-gated agent control and explicit-trust peer networking. None of them
expands the 1.0 release scope. Each requires a standalone experiment in
[research](docs/research/README.md) before entering a release milestone.

| Capability                                    | Built on                                                                                     | What it unlocks                                                                                                                                    | Experiment                                                                                                                       |
| --------------------------------------------- | -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| **Ephemeral full-stack branch previews**      | Unkernel, [static preview](services/preview/README.md), checkpoints, guest loopback bridge   | Run a CI-built Hono or FastAPI + React/Vite + SQLite/Postgres branch app in an offline browser tab beside a live terminal, with zero backend infra | [Full-stack branch preview](docs/research/README.md#can-a-ci-artifact-run-as-an-ephemeral-full-stack-branch-preview)             |
| **Interactive CLI/TUI PR previews and tests** | [Ratatui preview](examples/ratatui/README.md), scenario runner, screen diffs                 | Deterministic Ghostty VT regression checks in CI that publish clickable, side-by-side static failure previews with linked input                    | [Live TUI failure previews](docs/research/README.md#can-interactive-cli-and-tui-checks-emit-live-failure-previews)               |
| **Live shell branching and time travel**      | [Checkpoint probe](testbench/checkpoint.mjs), [OSC 133](docs/commands.md), case reducer      | Fork a live browser shell in ~300 ms for parallel debugging or agent attempts, scrub to earlier commands and reduce interactive failures           | [Command-boundary checkpoints](docs/research/README.md#can-command-boundary-checkpoints-support-time-travel-and-input-reduction) |
| **Verifiable agent runs with takeover**       | [1.3 agent collaboration](docs/specs/agent-collaboration.md), withheld checks, receipts      | Let agents test fixes inside forked offline guests while humans keep live takeover and verify patches against withheld checks                      | [Review agent work](docs/research/README.md#which-workflows-are-worth-building)                                                  |
| **Structured handoff and thin clients**       | [1.4 continuity](docs/specs/terminal-continuity.md), [OSC 133](docs/commands.md), row frames | Inspect structured command history in read-only mode, transfer control cleanly and attach from low-bandwidth or mobile browsers                    | [Cross-device transport](docs/research/README.md#does-cross-device-access-need-a-new-transport)                                  |
| **Progressive trust-ladder execution**        | [2.0 distributed execution](docs/specs/distributed-execution.md), digest-pinned manifests    | Triage an untrusted PR or repro offline in a browser tab, then promote the exact manifest to a local host or remote verifier with matching digests | [Target portability](#what-to-try-after-10)                                                                                      |
| **Executable runbooks and docs**              | Embeddable browser SDK, Obsidian adapter, offline guests                                     | Embed reviewed fixtures in Markdown, postmortems or Obsidian notes with an explicit Run action and zero host-shell access                          | [Run a Markdown example](docs/research/README.md#which-workflows-are-worth-building)                                             |
| **Serverless P2P branch and service sharing** | [Iroh guest demo](examples/iroh/README.md), independent WebRTC P2P study                     | Share one pinned guest HTTP preview port or terminal view between paired tabs or with a native host without a staging server                       | [Peer-shared branch preview](docs/research/README.md#can-paired-tabs-share-a-branch-preview-without-a-staging-server)            |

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
milestone only after recording the decision and moving any deferred work.
