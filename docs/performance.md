# Headless terminal measurements

## Proposed 1.0 budgets

For the [release decision](../ROADMAP.md#10-release-decision), agree on
limits per target in [#146](https://github.com/frangonf/potty/issues/146)
before evaluating the build. These are starting points for that review.
Record the revision, hardware, OS, Node and browser versions, workload
and raw counts. Run each comparison on the same otherwise idle machine.

- **Responsiveness.** In `pnpm bench:perf`, aim for idle p95 below 50 ms
  from key send to decoded snapshot. Record busy p95 separately. In
  [the browser soak](soak.md), propose p95 below 75 ms in every output
  phase from keydown to the animation frame after the accessible update.
  Measure physical key-to-visible echo separately against the
  [PRD's provisional idle goal](../specs/PRD.md) of 50 ms.
- **Reliability.** Require the same shell and screen on all 20 benchmark
  reattachments. In the soak, require every numbered response, grid
  change and final output marker, zero page errors and the same interactive
  shell throughout. Hold the build on any mismatch.
- **Memory.** Run `pnpm bench:soak --seconds 600 --cycles 3` for 30 minutes
  of output across three cycles. For the browser, runner, manager and each
  worker, compare median RSS in the last minute of the first and third
  recovery phases. Investigate an increase above the larger of 10% of the
  first median or 16 MiB. Also report the idle trend and peak per component.
  Repeat on the same build and profile repeatable growth under
  [#72](https://github.com/frangonf/potty/issues/72) before accepting the target.

The latency thresholds distinguish two measurement paths. The
[earlier browser run](../reports/acceptance/2026-12-17-platform-freeze.md#thirty-minutes-under-load)
measured a 44.4 ms p95 under load on one machine. The memory threshold
flags changes for investigation. Summed RSS can count shared pages twice.
Record any revised limits and their rationale before a new evaluation.

## Run the comparison

Use the pinned development shell. `pnpm bench:perf` runs the bundled WASM 1.1.0 small module. To use a separately downloaded copy, follow
the [WASM verification instructions](testbench.md#sidecar-wasm-experiment)
and supply the verified file.

```sh
POTTY_VT_WASM=/absolute/path/ghostty-vt-1.1.0-small.wasm pnpm bench:perf
```

The command creates fresh synthetic state in `.potty-dev` and prints the path
to `reports/performance.json`. It records the sample arrays and per-process
measurements. It has no application, vault or executable argument.

The native Coder engine was removed on 2026-12-17. The comparisons below are
historical and cannot be repeated with the current command.

## Browser frame costs

Use the [soak test](soak.md) to track process memory and keyboard latency.
For a shorter comparison run `pnpm bench:frames` with headless Chromium
installed or set `CHROME` to an absolute executable path. The test uses a
fresh profile and synthetic 100×30 screens. It changes either one row or
all 30 rows, discards four warm-up frames and measures the next 32.

Each workload runs twice, first with full snapshots and then with
`rows-v1`. Each JSON line reports body bytes and timings in milliseconds.
`engine` covers feeding bytes and reading a snapshot. `encode` covers
building the JSON response. A loopback server returns the prebuilt bytes
so `transfer` measures browser fetch through body text acquisition separately.
`decode` covers parsing the body, applying any row updates and preparing
an independent screen for the consumer. `render` measures synchronous work in the
SDK renderer including accessible text. `animation` includes the wait for
the next animation frame and the scheduled canvas draw. Physical display
latency, PTY scheduling, manager IPC and coalescing are outside this test.
Compare byte counts and timings on the same machine and browser.

On Linux x64 and Chromium 161, a one-row edit in this workload used
3,955 bytes with row updates versus 111,413 with full frames. Redrawing
every row used 111,413 bytes with either setting. Median encode time for
the one-row case went from 1.09 to 1.48 ms in that run. Recheck CPU costs
and end-to-end delay for the intended host before assuming a latency gain.

### Browser transport

The gateway advertises `rows-v1` on open. The browser acknowledges the
last screen sequence on each poll. The gateway compares against that
attachment's last delivered frame after coalescing intermediate updates.
Each replacement row carries its full visible text and all remaining styled
cells. An empty replacement clears the row. The browser reconstructs a full
snapshot before calling the listener.

The first frame, size and buffer changes, small screens and dense changes
use full snapshots. A missing base triggers a new full screen, even for
an idle shell. An older client can omit the acknowledgement and an older
gateway can omit the advertisement. Both continue to use full snapshots.
Worker, manager, guest and recording formats stay independent of this
HTTP optimization.

## Linux x64 baseline, 2026-12-12

Run `run-YHZcsR` used Nix Node 26.13.0 on Linux 6.12.118+deb13-amd64,
Coder beta.7 and the development wrapper 1.8.1 with the separately verified
1.1.0 small module. The machine was shared. Keep these numbers as observations.
Set acceptance budgets on target hardware after comparing actual UI workloads.

### Engine and snapshot processing

Each cell below is the median of three fresh processes. Each process warms up
for five batches. It then processes 160 batches of 512 styled UTF-8 lines and
a numbered marker, 7,701,810 input bytes total, at 100×30 with no scrollback.
Each batch feeds the engine, reads and validates a full snapshot, checks the
marker, measures JSON size, then yields. The largest frame was 103,622 bytes
in all twelve runs.

| Engine     | Placement     | MiB/s | CPU ms | Peak RSS KiB | Max timer gap ms |
| ---------- | ------------- | ----: | -----: | -----------: | ---------------: |
| Native     | Main loop     | 13.15 | 569.64 |       78,152 |             5.28 |
| Native     | Worker thread | 13.20 | 577.30 |       90,732 |             3.96 |
| WASM 1.1.0 | Main loop     | 26.89 | 344.01 |      106,908 |             4.72 |
| WASM 1.1.0 | Worker thread | 27.20 | 332.75 |      115,460 |             2.71 |

CPU combines process user and system time during the measured loop. Peak RSS
includes startup. The timer gap is the largest interval between ticks of a
2 ms main-loop timer, including the final partial interval. The worker keeps
the engine and serialization together and returns only aggregate metrics.
This omits frame transfers, PTYs, sockets, and rendering. The different engine
revisions and adapters also affect throughput. The result cannot isolate a
general native versus WASM speed difference.

### Two real PTYs and a local socket

The separate session run uses the current process-per-session architecture.
For each engine, 24 individual keys pass through a local socket to clean Bash.
Each latency ends on decoding the snapshot containing that key's response.
Repeat while another 100×30 PTY prints 3,000 characters and a marker per
iteration with a requested 20 ms sleep. Its client pauses reads until the
input samples finish, then must receive the drain marker. Reattach 20 times
on the existing connection. Check the same PID and last screen each time.
Percentiles use nearest rank. Values are milliseconds.

| Engine     | Idle p50 / p95 | Busy p50 / p95 | Reattach p50 / p95 |
| ---------- | -------------: | -------------: | -----------------: |
| Native     |  34.41 / 34.89 |  34.21 / 34.33 |      0.126 / 0.188 |
| WASM 1.1.0 |  34.63 / 35.73 |  34.16 / 34.55 |      0.099 / 0.125 |

The 33 ms snapshot timer dominates this small echo workload. A pane reopen
also needs connection setup, layout and drawing. The measurements exclude
those costs. They do not establish the PRD's provisional 50 ms visible echo goal.

## Decision

Keep the current process model during evaluation. In these short runs threads
used more memory and gave similar throughput. Evaluate the WASM adapter further
for its input support. Repeat on macOS with real painting, prolonged output,
a slow client, larger grids and full-screen applications before choosing the
production engine. Track total process-tree memory and UI stalls during that run.

## Candidate rerun

On 2026-12-12, Linux x64 run `run-JvOdI1` repeated the two-PTY workload
with protocol v5, the adaptive frame timer and the verified 1.1.0 module.
These are elapsed milliseconds to the decoded frame on a shared machine.
The input workload uses direct text, so keyboard event dispatch, IME, layout,
canvas painting and compositing are outside these numbers.

| Engine     | Idle p50 / p95 | Busy p50 / p95 | Reattach p50 / p95 |
| ---------- | -------------: | -------------: | -----------------: |
| Native     |  32.52 / 34.80 |  32.50 / 36.92 |      0.205 / 0.287 |
| WASM 1.1.0 |  32.77 / 36.15 |  32.95 / 45.40 |      0.165 / 0.643 |

The WASM idle p95 was below the provisional 50 ms target. The busy p95
increased from 34.55 ms in the earlier run. These two observations do not
establish a cause or a stable budget. Keep full frames and measure the
renderer on target hardware before changing delivery or claiming UI latency.
