# Platform freeze acceptance · 17 December 2026

**The scoped macOS checks passed.** The candidate remains private. Memory
growth needs investigation, and several release checks remain open. See the
[testing guide](../../docs/testing.md) for the procedure and safety limits.

## Tested build

- Potty #70, `8b57b5099686236628a680370b815f42c66f86eb`
- macOS 27.0.1 arm64, Node 26.15.0, Ghostty WASM 1.1.0 with wrapper 1.11.1
- Obsidian 1.15.1, normal plugin 1.0.0-rc.2 in a synthetic vault, clean foreground shells
- Headless Chromium 156 and 159. Hosted checks used Linux x64 and Chromium 159.

## Results on #70

The [client suite](../../docs/development.md) ran with `pnpm bench:clients`.
It uses a simulated Obsidian host. The installed plugin checks ran separately
in the [approved test vault](../../docs/testing-safety.md).

| Scenario             | Check and observation                                                                                                                                                                                                                                                                                      | Result |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| Baseline             | `pnpm check` passed 151 harness tests and 65 probes with no skips. The separate bench repeated the 65 probes. Toolchain, workflow policy and history scan passed.                                                                                                                                          | Pass   |
| Hosted CI            | GitHub Actions run `49957316036` passed Project checks and Workflow policy, including the packaged plugin in a simulated host and the browser suite.                                                                                                                                                       | Pass   |
| Installed plugin     | Typing, interrupt, history, Find and focus recovery worked. A split changed the grid from 194×37 to two 94×37 panes. Closing it restored the original grid. Ten rapid reopenings preserved one shell and its screen.                                                                                       | Pass   |
| Rendering and input  | Wide glyphs, wrapping, three cursor shapes, palette changes and tmux screen restoration passed. The screenshot was blank, so color checks used canvas pixels. Synthetic composition and paste worked. Unsafe multiline paste was refused and concealed text stayed out of selection and accessible output. | Pass   |
| Foreground lifecycle | Cancelling preserved the shell. A shell that exited with code 7 retained its final screen. Restarting the empty sidecar produced a fresh shell. Stopping it left no test sessions or manager.                                                                                                              | Pass   |
| Client handoff       | Obsidian and Chromium each watched without control, then took control after explicit release. The process and variables survived both transfers. An independent SDK consumer also detached and reattached successfully.                                                                                    | Pass   |
| CLI and limits       | Two terminal devices verified read-only watch, resize, interrupt, detach and exit status. Lowering the limit from eight to one preserved all eight shells and blocked new launches.                                                                                                                        | Pass   |
| Job results          | Only explicit capture retained plain text. The 33rd job evicted the oldest result. The journal omitted output. ShittyUI reopened the exact failed line and released control of the same shell.                                                                                                             | Pass   |
| Offline agent        | Codex CLI 0.177.3 ran inside the ARM64 Alpine browser guest. A simulated provider verified a single reply and a two-turn command with its result on both Chromium versions.                                                                                                                                | Pass   |
| Packaging            | Verified 416 standalone, 411 plugin and eight SDK file hashes after extraction. The plugin installation guide sits outside its checksum list.                                                                                                                                                              | Pass   |
| Upgrade and rollback | Replaced #69 with #70 and restored #69 in disposable directories. Settings, shells and jobs worked at every stage. The installed test vault separately advanced to #70 and retained its settings.                                                                                                          | Pass   |

The rollback baseline was Potty `0a2a1a3dff36d44dc8ec7f50a98ba3bef2a0c400`.
The ShittyUI checks used `8e7e98deff52ab762447fee1699977af150ee922` at desktop
and mobile widths.

## Fixes and retests

- Fast tasks could finish in history while the live panel lost the exit.
  Tests reproduced a resize during worker shutdown and a late browser send
  during the final poll. After the fixes, the panel, output and history
  agreed on all 20 tasks alternating between exit codes 0 and 7.
- Exported recordings previously displayed a live connection prompt. A new
  export played offline with a read-only label, preserved the final screen
  and omitted concealed text. Playback, pause, seek and restart passed.
  Existing exports retain their embedded viewer.

## Thirty minutes under load

Chromium 156 sent a key about twice a second and resized every 30 keys.
A second terminal printed colored 3,000-character lines with 20 ms sleeps.
Other acceptance work overlapped part of the run.

All **3,596 keys** received the expected numbered response. The same shell
stayed connected across 119 resizes. The background terminal delivered
53,927 snapshots and its final marker. No browser page errors occurred.

Time from key dispatch to accessible text plus the next animation frame was
36.4 ms median, 44.4 ms p95 and 74 ms maximum. The first and last 120 keys
each had a p95 of 43.7 ms. Physical display latency remains unmeasured.

| Resident memory                |   Start |    Peak |     End |
| ------------------------------ | ------: | ------: | ------: |
| Sidecar and descendants        | 213 MiB | 330 MiB | 250 MiB |
| Entire test including Chromium | 693 MiB | 829 MiB | 815 MiB |

**Follow up on memory.** Total median RSS rose from 619.5 MiB in minutes
5–10 to 818 MiB in minutes 25–30. Summing processes can count shared pages
more than once. Profile the browser and workers separately over a longer
run before drawing conclusions about leaks.

The 30-minute test used a temporary browser script. The separate
[`pnpm bench:perf` benchmark](../../docs/performance.md) measures time to a
decoded snapshot. After the browser run, its p95 was 34.51 ms at idle and
33.80 ms with output from a second terminal.

## Earlier evidence and open checks

- **NetBird remains partial.** On #62 (`fbfb5569af14203593b5ac22336b728296ef3166`),
  private routed access worked. Withdrawing the exit route blocked both
  ordinary and DNS-independent HTTPS requests. Both recovered on restoration.
  A direct-peer timeout was inconclusive. Confirm a known denial, exit
  identity and ephemeral peer cleanup. Live checks were deferred on #70.
- **Earlier failures.** On #65 (`a024079be369b57361e5fe4c7950d8459e53364c`),
  two packaged NetBird checks failed during identity cleanup before retries
  passed. A fixture mode assertion failed under umask `077` and passed under
  `022`. On #66 (`7fab43b7f1b67909c68aa71fcfcb992e08d526b3`), the separate
  Dependabot workflow failed at startup. The identity cleanup and workflow
  failures remain unexplained.
- **Still untested on this build.** Physical input methods, the system
  clipboard, screen reader navigation, a Linux desktop window, live SSH
  and a paid provider request. App restart, crash recovery and persistent
  sessions require an approved isolated environment.
- **Distribution remains open.** Verify installation, upgrade and removal
  on a clean machine, distribution signing and redistribution approval.
