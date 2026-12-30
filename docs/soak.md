# Sustained output and idle recovery

Use this benchmark to investigate [#72](https://github.com/frangonf/potty/issues/72)
and compare with the [platform run](../reports/acceptance/2026-12-17-platform-freeze.md).
Run from a clean checkout on an otherwise idle machine. Use the
[development environment](development.md), an installed Playwright Chromium
or an absolute `CHROME` executable path, and system `ps` in `/usr/bin` or `/bin`.
The benchmark opens a loopback gateway and headless browser in a fresh
synthetic project, with two clean foreground shell sessions. It does not open
Obsidian or use a saved browser profile.

```sh
pnpm bench:soak --seconds 3 --cycles 1
pnpm bench:soak
pnpm bench:soak --seconds 1800 --cycles 1
```

The smoke run checks the harness. Defaults are 60 seconds per phase and
three cycles, about seven minutes overall. The last command gives 30 minutes
of uninterrupted output and takes about 90 minutes total. For 30 minutes of
load split across three cycles use `--seconds 600 --cycles 3`. Durations can
range from 2 to 3600 seconds and cycle counts from 1 to 10.

## Workload

1. Warm up for 15 seconds or one phase, whichever is shorter.
2. Measure a control phase with the second shell idle.
3. For each cycle, have the second shell print a colored 3,000-digit line
   repeatedly with a 20 ms sleep. The runner consumes its terminal snapshots.
   Stop the loop after one phase and wait for its final marker.
4. Measure recovery with that same shell idle for one phase before repeating.

Throughout, the browser sends one key about every 500 ms to the first shell
and alternates viewport sizes every 30 keys (more often for short runs).
The shell accepts only `x`. Each key must produce its numbered acknowledgement
on the last nonblank line of the accessible screen. The harness checks the
count again at the end of each phase so a stale reply cannot hide a duplicate.
An invalid byte stops the host reader on `ACK-0!` even if a valid key
is already queued.
Latency spans browser keydown through the next animation frame after that
update. This excludes the driver round trip and does not measure display
scanout. The test also waits for grid changes on resize.

The host and guest probes both track the largest gap between output
snapshots, including the start and end of each output phase. Each phase
must receive at least two snapshots and never go more than ten seconds
without one. The reported count and longest gap must together account for
the requested duration. A resumed writer cannot hide a stall. See `maxOutputGapMs`
on the output phases. Older host reports without this measurement
remain readable.

## Reading the result

On success, the command prints the path to `.potty-dev/run-*/reports/soak.json`.
It records Git HEAD, whether the same checkout was clean at both ends,
the start time, runtime versions, settings, elapsed time, acknowledged
keys and resizes. Start and elapsed times share a clock that begins after
fixture and browser setup, just before warmup. Keep local fixture files
private. The JSON excludes process IDs, local paths and terminal contents.

Each phase includes latency percentiles in milliseconds, including the first
and last 120 keys (overlapping on short runs), and a count of output-session
snapshots. Samples at phase boundaries and roughly every five seconds give
elapsed milliseconds and RSS in KiB for the runner including gateway, Chromium
processes combined, manager and each worker. Shell children are excluded.
The `chromiumKiB` field splits browser RSS into the main process, renderers,
GPU and other processes. `pnpm report:soak` checks that each split adds up
to the recorded total, then reports the same trend for each group. Earlier
reports without a split still work. Compare medians independently. The
median of the sum can differ from the sum of the medians.

Compare each component's control trend with its peaks under load and its
end-of-recovery values across cycles. Check whether those values level off,
and compare the first and last latency windows. Repeat any growth on the
same revision and browser before profiling that component. Shared pages can
be counted multiple times, and allocators may retain memory after a peak.
RSS alone cannot establish a leak. If Chromium grows, run the separate
[accelerated profile](input-load.md#profile-chromium) to compare renderer
RSS with JavaScript heap use and DOM counts after collection.

If a phase throws, the runner attempts to save `soak-partial.json` before
returning the failure. It includes completed phases, the interrupted phase's
samples and latency summary, and the last key counts seen at keydown, the
screen update and the animation frame if the page still responds. An optional
`unexpected` count of zero marks an incorrect byte. A positive count means
the shell acknowledged more keys than the page had sent. The top-level
key and resize counts in this file are attempts. Samples include the system's
one-minute load average (`load1`) for context. A partial report cannot pass the
candidate comparison. A process kill can still prevent writing a report.

## Check the cost of recording browser traffic

If renderer RSS grows in both runs, separate DevTools recording from the
work done in the app. Set `CHROME` to the absolute path of the matching
Playwright Chromium test executable. The diagnostic launches a fresh
headless profile with a private debugging pipe and no debugging listener.
Use the same executable for every run. Do not select an installed editor
or an existing browser profile.

```sh
pnpm bench:soak --seconds 3 --cycles 1 --devtools off
pnpm bench:soak --seconds 600 --cycles 3 --devtools default
pnpm bench:soak --seconds 600 --cycles 3 --devtools bounded
pnpm bench:soak --seconds 600 --cycles 3 --devtools off
```

All three modes use Playwright over the same Chromium debugging protocol.
The **default** arm keeps its network recording settings. The **bounded**
arm asks DevTools to retain at most 1 MiB of payloads in total and
256 KiB per resource. These limits apply to recorded payloads only.
The diagnostic requires a successful reply to that request on the same
DevTools session that delivered the page's first session listing.
The **off** arm stops network event recording on the page after setup.
The browser and app continue to make and consume requests normally.
The harness checks that the requested recording state took effect.

The same key, screen, resize, output and identity checks run in all
three modes. A page PerformanceObserver counts completed input, poll
and list responses and their encoded body bytes. The report retains
only totals. None of these modes forces garbage collection.
Compare request volumes, latency and the renderer RSS trend. Repeat each
setting and reverse the order to check for drift.

These are diagnostics. Use the ordinary standalone host command without
`--devtools` for release evidence.
A diagnostic cannot clear a flag on the standard run.

## Summarize the candidate profile

Before the run, agree on the [proposed budgets](performance.md#proposed-10-budgets)
and record the candidate revision and target in [#146](https://github.com/frangonf/potty/issues/146).
Use the report path printed by the benchmark.

```sh
pnpm bench:soak --seconds 600 --cycles 3
pnpm report:soak .potty-dev/run-EXAMPLE/reports/soak.json
```

Allow about 70 minutes for the control and three output and recovery cycles.
The second command prints Markdown for the acceptance report. It rejects
short runs, incomplete phases and gaps longer than ten seconds between RSS
samples. A p95 of 75 ms or more in any output phase or growth above the
larger of 16 MiB and 10% between the first and third recovery medians
sets a nonzero exit status. Comparisons use unrounded values.

## Compare two runs

Repeat the full command on the same otherwise idle host. Supply both report
paths in one call. Use `--json` for unrounded measurements with memory in KiB.

```sh
pnpm report:soak FIRST/soak.json SECOND/soak.json
pnpm report:soak --json FIRST/soak.json SECOND/soak.json
```

Standalone pairing requires two non-overlapping reports with matching revision,
platform, architecture, Node, Chromium and driver settings. Both runs must start
and finish on clean checkouts of that revision. Older reports without
start times or checkout checks still work individually. The command checks
the resize count against cumulative acknowledgements after each phase.
Both reports must pass independently. It lists components that exceeded
the growth limit twice so you can profile them first.

Review the control trend and peak load alongside the two runs. Load average
cannot establish that the same machine was idle. Record the host conditions,
separate idle benchmark, target hardware, package checksums and other
acceptance checks alongside the comparison. Keep JSON local.

## Offline Unkernel guest

```sh
pnpm bench:guest-soak --seconds 3 --cycles 1
pnpm bench:guest-soak --seconds 600 --cycles 3
```

This separate workload runs two PTYs inside one offline Linux guest.
Playwright supplies the page, the SDK worker and two WASM assets from
memory. The page uses the public session and guest APIs. No gateway,
host shell, network enrollment or saved VM is needed.

```text
Chromium page   [keys, resize, decoded screens, accessible text]
                               ⇅
SDK worker      [Ghostty for each PTY, one Unkernel guest]
                      ⇅                        ⇅
Guest Linux     [numbered replies]       [colored output]
```

The phase lengths and input cadence match the host test. Each real
keydown must produce the next numbered screen. Latency ends on the
animation frame after the decoded snapshot updates the page. A resize
must change the emulator and the grid read inside the guest. The
probe checks both session identities, exclusive control, wrapped color
output and a final marker on each drain. Before warmup and after each
recovery it switches to the alternate screen and back, checking text,
cells, cursor and dimensions. Disposal must close the worker.
[Transient VM checkpoints](research/README.md#can-command-boundary-checkpoints-support-time-travel-and-input-reduction)
are a separate experiment.

The command prints the path to `guest-soak.json` in a fresh test fixture.
A failure during the exercise retains `guest-soak-partial.json`.
If the final marker fails, the partial report keeps the measured phase
without claiming that output drained.
Both files omit screen contents and process IDs. Each phase includes
latency, grid changes, matching output snapshots, process memory samples
and a final guest reading of `MemTotal` and `MemAvailable` in KiB.
The guest watches for colored frames from just before the timed output
phase through the final checks and memory read, until the drain request.
Use the count to check progress. Dividing by the timed phase length would
include extra frames. Outside output phases this guest counter is inactive.
Guest memory is the Linux kernel's view of its own RAM. The renderer
group includes the worker and is already part of Chromium RSS. Never
sum those three readings.

Only the full three-cycle, 600-second profile computes `diagnostic`.
Use the host comparison thresholds as investigation triggers on the
guest's own samples. Check each output p95 against 75 ms and compare
the first and third recovery medians for the browser, renderer group
and runner separately. Review every entry in `diagnostic.investigate`.
Use the artifact hashes to check that two runs loaded identical assets.
Guest timings have their own baseline and make no release decision.

## Run the long checks in parallel

The [December 30 parallel run](../reports/acceptance/2026-12-30-guest-soak.md)
shows how to read the guest memory measurements and compare all five
profiles. All ten jobs overlapped for just over 70 minutes.

```sh
# Short host and guest check, two jobs
pnpm bench:soaks --seconds 3 --cycles 1

# Two runs of each profile, up to ten concurrent jobs
CHROME=/absolute/path/to/test-chromium pnpm bench:soaks \
  --profiles all --seconds 600 --cycles 3 --runs 2 --jobs 10
```

Run the matrix once per checkout. It builds the SDK once, then starts
isolated Node processes. Each run owns a new fixture, temporary
directories, browser profile and report. Host gateways use ephemeral
loopback ports. `pnpm bench:clients` exercises both host and guest with
two-second phases on CI.

- `--profiles` accepts a comma-separated subset of `host,guest,default,bounded,off`
  or `all`. The default is `host,guest`. The last three names select
  [host recording diagnostics](#check-the-cost-of-recording-browser-traffic)
  and require an absolute `CHROME` path.
- `--runs` accepts 1 or 2. A second run queues the profiles in reverse
  order. Jobs start as slots become available, so repeats can overlap.
- `--jobs` accepts 1 through 10 and defaults to 2. Each job needs its
  own Chromium process tree. Lower the limit if RAM or CPU is scarce.
  A full run takes about 70 minutes per batch. With ten free slots the
  second command starts all ten tests together.

Read `soak-matrix.json` at the printed path for the ordered results and
individual report paths. A failed child leaves the rest of the queue
running. Interrupting the parent cancels outstanding work. If a timed-out
or cancelled child writes a partial report and returns its path, the
summary links it. Each child also watches a private connection to the
coordinator. If the coordinator dies abruptly, the child stops its own
process group. The coordinator cannot save a summary in that case.

A nonzero exit signals a failed, timed-out or cancelled job. Completion
verifies the expected phase order, input and resize totals, output
continuity and memory sample windows. A gap longer than ten seconds
between memory samples invalidates the run, including across phase
transitions. For a full profile, check each result's `investigate`
list separately for latency or memory flags.

**Treat concurrent measurements as diagnostics.** A scheduled limit
greater than one sets `parallelJobs` and records the fixture identity
in each local report. Two distinct concurrent host reports with matching
settings can be compared with `pnpm report:soak` even if they overlap.
Its summary keeps the flags and omits the fixture IDs. A parallel report
cannot be paired with a standalone run. `parallelJobs` records the slot
limit. Check the companion profiles and failures in the matrix and compare
the individual start and elapsed times to establish actual overlap.
Use the ordinary standalone commands on an idle machine for an acceptance
comparison.
