# Acceptance reports

Dated acceptance summaries for private Potty release candidates. Preserve
earlier reports as historical evidence; each run applies only to its tested
revision and environments.

## Current assessment

- [December 30 Linux x64 candidate](2026-12-30-linux-rc.md) records
  the frozen build, paired browser measurements, diagnostics and
  outstanding release decisions. Keep the packages private.
- [December 30 integration checks](2026-12-30-integration.md) cover
  the four pending roadmap stacks and a separate test with the external
  SDK. The combined trees have their own results.

## Historical reports

- [December 29 Linux x64 candidate](2026-12-29-linux-rc.md) records
  the interrupted run and investigation into unread input replies.

- [2026-12-17-platform-freeze.md](2026-12-17-platform-freeze.md) — macOS arm64
  platform freeze rehearsal on `#70` (`8b57b5099686236628a680370b815f42c66f86eb`).

## Performance diagnostics

- [December 30 guest and host soaks](2026-12-30-guest-soak.md) compare
  ten overlapping jobs, including two offline Unkernel guests. Use the
  shared-machine results to investigate memory and latency. Standalone
  runs on an idle target are still required for acceptance.

## Recording a new `1.0.0-rc.x` decision

Copy the sanitized template below to `YYYY-MM-DD-<scope>.md`, fill in every
row from a single recorded revision, and link the report in
[#146](https://github.com/frangonf/potty/issues/146). Follow
[testing safety](../../docs/testing-safety.md) and omit personal details,
IP addresses, private paths, credentials, setup keys, and terminal contents.
Keep raw logs and JSON outputs local in `.potty-dev/`.

Hold any target that is missing required evidence; narrow scope explicitly
rather than claiming unverified coverage.

---

## Sanitized `1.0.0-rc.x` acceptance template

```markdown
# 1.0.0-rc.x acceptance · DD Month YYYY

**Decision summary:** <Ship / Narrow scope / Hold per target>. See
[#146](https://github.com/frangonf/potty/issues/146) and the
[1.0 release decision](../../ROADMAP.md#10-release-decision).

## Build freeze

- **Revision:** `<git rev-parse HEAD>`
- **Candidate version:** `1.0.0-rc.<n>`
- **Runtime & engine pins:** Node `<version>`, Ghostty WASM `<version>`
  (`@gkoreli/ghostty-vt-js` `<version>`), Unkernel `<version>`
- **Builder umask:** `<0022 | 0077>`

| Target            | Artifact / package | Archive SHA-256 | Test environment (OS, arch, browser/host) |
| ----------------- | ------------------ | --------------- | ----------------------------------------- |
| Linux x64 CLI/web | `<archive>`        | `<sha256>`      | `<OS / kernel / Chromium>`                |
| Linux x64 desktop | `<archive / deb>`  | `<sha256>`      | `<OS / display / WebKitGTK>`              |
| macOS arm64       | `<archive>`        | `<sha256>`      | `<macOS / Chromium>`                      |
| Obsidian plugin   | `<archive>`        | `<sha256>`      | `<Obsidian version / synthetic vault>`    |
| Browser SDK       | `<tarballs>`       | `<sha256>`      | `<independent consumer / Node / browser>` |

## Performance and memory budgets

Agreed prior to evaluation per
[proposed 1.0 budgets](../../docs/performance.md#proposed-10-budgets):

- `pnpm bench:perf` idle p95: `< 50 ms` (observed: `<idle p95>` ms; busy p95:
  `<busy p95>` ms; 20/20 reattachments: `<pass/fail>`)
- Browser soak keydown-to-RAF p95: `< 75 ms` in every output phase (observed:
  `<phase 1 / phase 2 / phase 3>` ms; max: `<max>` ms; page errors: `<0>`)
- Browser soak memory (`pnpm bench:soak --seconds 600 --cycles 3`, idle host):
  recovery 1 -> recovery 3 median RSS delta within `max(10%, 16 MiB)` per
  component ([#72](https://github.com/frangonf/potty/issues/72))

| Component          | Start (MiB) | Recovery 1 median | Recovery 2 median | Recovery 3 median | Delta | Peak (MiB) | Budget status |
| ------------------ | ----------: | ----------------: | ----------------: | ----------------: | ----: | ---------: | ------------- |
| Browser            |         `-` |               `-` |               `-` |               `-` |   `-` |        `-` | `<Pass/Hold>` |
| Runner             |         `-` |               `-` |               `-` |               `-` |   `-` |        `-` | `<Pass/Hold>` |
| Manager            |         `-` |               `-` |               `-` |               `-` |   `-` |        `-` | `<Pass/Hold>` |
| Interactive worker |         `-` |               `-` |               `-` |               `-` |   `-` |        `-` | `<Pass/Hold>` |
| Output worker      |         `-` |               `-` |               `-` |               `-` |   `-` |        `-` | `<Pass/Hold>` |

## Core acceptance matrix

Mark every row `Passed`, `Failed`, `Blocked`, or `Excluded` with evidence and
rationale ([platform acceptance](../../docs/platform.md#acceptance)).

| Area          | Tracking | Check and sanitized observation                                                                                                    | Status  |
| ------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------- |
| Automated CI  | `#146`   | `Project checks`, `macOS ARM64 checks`, `Linux desktop smoke`, `Workflow policy` (run URL)                                         | `<...>` |
| Runtime/soak  | `#72`    | Sustained output, latency, per-component RSS recovery trend, zero mismatches                                                       | `<...>` |
| CLI & web     | `#146`   | CLI-to-browser handoff, unchanged shell state, observer restrictions, job exit status, opt-in transcript, offline replay           | `<...>` |
| SDK consumer  | `#146`   | Independent consumer against packed tarballs (`@potty/session`, `@potty/react`)                                                    | `<...>` |
| Linux desktop | `#74`    | Production window on a real display: focus, scaling, keyboard, clipboard, accessibility, client handoff                            | `<...>` |
| Obsidian      | `#76`    | Approved synthetic vault: physical keyboard, IME, paste, selection, resize, screen reader, pane reopening                          | `<...>` |
| Lifetime      | `#75`    | Isolated machine only: persistent sessions, app quit/restart, crash recovery, stale/incompatible endpoints                         | `<...>` |
| Live SSH      | `#146`   | Approved test host using system OpenSSH; private details omitted                                                                   | `<...>` |
| NetBird       | `#73`    | Access policy, exit identity and ephemeral peer cleanup, or explicit exclusion from this candidate                                 | `<...>` |
| Distribution  | `#76`    | Clean install, upgrade, rollback, removal, permissions, signing, `THIRD_PARTY.md`, GPL source archive, and `docs/update-policy.md` | `<...>` |

## Non-blocking `1.0.0-rc.x` workstreams

Each workstream enters a shippable RC only after its linked check passes;
missing evidence narrows the RC without blocking verified core targets.

| Workstream                 | Tracking       | Sanitized evidence / current status | Included in RC? |
| -------------------------- | -------------- | ----------------------------------- | --------------- |
| Reproducible execution     | `#147`, `#148` | `<...>`                             | `<Yes / No>`    |
| Persistent browser storage | `#149`         | `<...>`                             | `<Yes / No>`    |
| Agent collaboration        | `#150`         | `<...>`                             | `<Yes / No>`    |
| Terminal continuity        | `#151`         | `<...>`                             | `<Yes / No>`    |
| Distributed execution      | `#152`         | `<...>`                             | `<Yes / No>`    |

## Per-target release decision

| Target            | Decision                 | Rationale and follow-up issues |
| ----------------- | ------------------------ | ------------------------------ |
| Linux x64 CLI/web | `<Ship / Narrow / Hold>` | `<...>`                        |
| Linux x64 desktop | `<Ship / Narrow / Hold>` | `<...>`                        |
| macOS arm64       | `<Ship / Narrow / Hold>` | `<...>`                        |
| Obsidian plugin   | `<Ship / Narrow / Hold>` | `<...>`                        |
| Browser SDK       | `<Ship / Narrow / Hold>` | `<...>`                        |
```
