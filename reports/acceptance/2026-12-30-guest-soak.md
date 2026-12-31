# Offline guest and host soaks on Linux x64, 2026-12-30

**Both offline guests stayed within the investigation limits.** Chromium
RSS changed by +2.17 and −10.16 MiB between the first and third recoveries.
The slowest guest output phase had a keydown-to-frame p95 of 29.6 ms.
Both guest workers closed on disposal.

All ten jobs completed. The ordinary host and the default recording
control each exceeded the browser memory limit twice. With network
recording disabled, browser RSS changed by +1.64 and −1.49 MiB. Memory
use looks acceptable for this offline guest and for this host workload
with recording off. All four recording flags remain open for
[#72](https://github.com/frangonf/potty/issues/72). The tests shared a
machine. Release decisions still require the [standalone comparison](../../docs/soak.md#compare-two-runs)
on an idle target.

## Workload and concurrency

The [SDK stack](https://github.com/frangonf/potty/stack/277) was at
[`20113bf3865ea965a6a0fade6e85c1ff3063afd1`](https://github.com/frangonf/potty/commit/20113bf3865ea965a6a0fade6e85c1ff3063afd1).
All reports identified that revision and a clean checkout before and
after the run. The test used Linux 6.12.122 x86_64 on an AMD Ryzen 5 3600
with 12 logical CPUs and 38 GiB of RAM, Node 26.15.1, pnpm 12.9.0,
Playwright 1.66.1, headless Chromium 161.0.8219.4 and Unkernel
`0.3.0-261211-8c60aa6`.

```sh
CHROME=/absolute/path/to/test-chromium pnpm bench:soaks \
  --profiles all --jobs 10 --runs 2 --seconds 600 --cycles 3
```

The [runner](../../docs/soak.md#run-the-long-checks-in-parallel) built
the SDK once. Every job owned a fresh project, browser and report.
Each job ran a 15-second warmup, a ten-minute control and three pairs
of ten minutes of output and ten minutes of recovery. The interactive
PTY kept receiving keys and resizes throughout. The output PTY wrote
colored 3,000-digit lines with a 20 ms sleep, then confirmed each drain.

The measurements spanned 15:57:51.650 to 17:08:10.575 UTC. All ten
windows overlapped for 4,216.935 seconds, just over 70 minutes. The same ten
job processes were present during the control, first load and all three
recoveries. None of the 135 distinct processes tracked in those checks
was active after shutdown. Project checks in separate checkouts overlapped
the control and finished before the first output phase. Peak sampled
one-minute system load was 14.87.

## Input and output

All 83,958 keys produced the next numbered acknowledgement. The
2,792 resize checks and 30 drains succeeded. The driver sends a key
roughly every half second and resizes every 30 keys. Timing affects the
number sent. No page errors were reported.

Latency in milliseconds runs from keydown to the animation frame after
the decoded update. It excludes physical input and scanout. The p95
limit is strictly below 75 ms in **each** output phase. The maximum in
the table covers the same three phases. The snapshot gap includes the
start and end of each monitored window. No gap exceeded ten seconds.

| Job       |  Keys | Resizes | Output p95 by cycle (ms) | Max (ms) | Output snapshots | Max gap (ms) | Investigate |
| --------- | ----: | ------: | ------------------------ | -------: | ---------------: | -----------: | ----------- |
| guest 1   | 8,407 |     280 | 29.1 / 28.9 / 29.1       |     38.0 |           36,143 |        109.1 | None        |
| guest 2   | 8,407 |     280 | 29.5 / 29.1 / 29.6       |     39.4 |           36,120 |         81.1 | None        |
| host 1    | 8,393 |     279 | 25.0 / 25.0 / 24.8       |     32.5 |           55,324 |         59.7 | Browser RSS |
| host 2    | 8,393 |     279 | 24.8 / 24.7 / 25.0       |     35.9 |           55,324 |         60.5 | Browser RSS |
| default 1 | 8,393 |     279 | 24.7 / 25.0 / 24.8       |     39.2 |           55,329 |         62.7 | Browser RSS |
| default 2 | 8,393 |     279 | 24.9 / 25.0 / 25.1       |     34.3 |           55,330 |         57.3 | Browser RSS |
| bounded 1 | 8,393 |     279 | 24.8 / 24.8 / 24.7       |     37.9 |           55,324 |         56.2 | None        |
| bounded 2 | 8,393 |     279 | 24.6 / 25.1 / 25.0       |     31.7 |           55,326 |         55.2 | None        |
| off 1     | 8,393 |     279 | 24.4 / 24.4 / 24.1       |     32.5 |           55,319 |         58.4 | None        |
| off 2     | 8,393 |     279 | 24.5 / 24.5 / 24.5       |     29.2 |           55,322 |         55.2 | None        |

The [guest probe](../../docs/soak.md#offline-unkernel-guest) used two
distinct Linux PTYs in one offline worker per browser. It checked the
primary and alternate screens before warmup and after every recovery.
The decoded cells, cursor, screen identity and in-guest dimensions all
matched. The guest counts only matching wrapped, colored snapshots through
the final checks before drain. The host counts output-session snapshots.
These counts establish continued activity. They do not measure writer
throughput.

## Browser memory

RSS below is in MiB. Each recovery value is the median over its final
minute. Change is recovery 3 minus recovery 1, about 40 minutes apart.
The [investigation limit](../../docs/performance.md#proposed-10-budgets)
is the larger of 16 MiB and 10% of the first median. Comparisons used
unrounded samples. Each job collected 851 process samples. The longest
interval between samples, including phase transitions, was 5.205 seconds.

| Job       | Recovery 1 | Recovery 2 | Recovery 3 | Change | Limit |   Peak | Renderer change |
| --------- | ---------: | ---------: | ---------: | -----: | ----: | -----: | --------------: |
| guest 1   |     565.80 |     581.65 |     567.96 |  +2.17 | 56.58 | 683.23 |           +2.18 |
| guest 2   |     583.52 |     570.90 |     573.36 | −10.16 | 58.35 | 681.14 |          −10.27 |
| host 1    |     501.98 |     535.02 |     569.24 | +67.25 | 50.20 | 575.84 |          +69.14 |
| host 2    |     502.16 |     538.14 |     568.86 | +66.70 | 50.22 | 575.74 |          +69.07 |
| default 1 |     595.72 |     631.95 |     664.27 | +68.55 | 59.57 | 670.17 |          +69.35 |
| default 2 |     596.90 |     634.26 |     665.91 | +69.01 | 59.69 | 671.34 |          +69.17 |
| bounded 1 |     579.35 |     600.80 |     618.13 | +38.79 | 57.93 | 624.18 |          +40.88 |
| bounded 2 |     580.29 |     600.63 |     620.29 | +40.00 | 58.03 | 627.18 |          +40.08 |
| off 1     |     545.32 |     545.78 |     546.96 |  +1.64 | 54.53 | 555.09 |           +1.54 |
| off 2     |     548.10 |     547.27 |     546.62 |  −1.49 | 54.81 | 555.95 |           −1.05 |

The browser total sums Chromium processes and can double-count shared
pages. It already includes the renderer. The host checks apply their
memory thresholds to the browser total, runner, manager and both PTY
workers. Only the browser was flagged. The guest also checks its renderer
group separately because it includes the Linux worker.

### Host recording controls

`host` used ordinary Playwright settings. The other three host profiles
used a private debugging pipe with default network recording, bounded
recording or recording disabled. All six controlled runs observed 17,065
send responses, 8,672 polls and either 1,405 or 1,406 list responses.
The encoded totals differed by at most 472 bytes. The browser still made
the app requests when recording was off.

Paired `pnpm report:soak` comparisons returned a memory flag for `host`
and `default`. The `bounded` and `off` pairs stayed within their limits.
The earlier [blank-page control](https://github.com/frangonf/potty/blob/bebbb2c6bda2815cfdeba824032f638819b8bc03/reports/acceptance/2026-12-30-linux-rc.md#blank-page-control)
also showed substantial recording costs without terminal code. The
observations point to recording as the main driver of this host trend.
They cannot rule out other growth on a different workload or over longer
periods.

### Guest memory

Guest renderer and Node runner RSS are in MiB. The renderer includes
the page and worker. The two idle readings are the first and last
control samples.

| Run | Process  | Idle start | Idle end | Recovery 1 | Recovery 2 | Recovery 3 | Change | Limit |   Peak |
| --- | -------- | ---------: | -------: | ---------: | ---------: | ---------: | -----: | ----: | -----: |
| 1   | renderer |     223.16 |   242.96 |     281.89 |     297.75 |     284.08 |  +2.18 | 28.19 | 399.33 |
| 1   | runner   |     223.76 |   190.21 |     200.81 |     201.96 |     201.60 |  +0.79 | 20.08 | 223.89 |
| 2   | renderer |     222.60 |   240.48 |     298.81 |     286.20 |     288.54 | −10.27 | 29.88 | 396.43 |
| 2   | runner   |     223.63 |   191.74 |     201.46 |     202.35 |     203.04 |  +1.57 | 20.15 | 224.50 |

Linux inside each guest reported 375,868 KiB of total RAM throughout.
The following values are guest `MemAvailable` in KiB at each phase end.
Both guests had the same available RAM after recoveries 1 and 3. These
readings describe memory inside the VM. Never add them to Chromium RSS.

| Run |  Warmup | Control | Output 1 | Recovery 1 | Output 2 | Recovery 2 | Output 3 | Recovery 3 |
| --- | ------: | ------: | -------: | ---------: | -------: | ---------: | -------: | ---------: |
| 1   | 365,748 | 365,748 |  365,648 |    365,692 |  365,644 |    365,692 |  365,656 |    365,692 |
| 2   | 365,732 | 365,732 |  365,640 |    365,692 |  365,592 |    365,644 |  365,660 |    365,692 |

### Guest assets

Both guests loaded the same five resources from memory. Each worker
remained attached to its original two PTYs until teardown. The check
covers decoded terminal screens. VM checkpoint restore and live network
access were outside this exercise.

| Resource               | SHA-256                                                            |
| ---------------------- | ------------------------------------------------------------------ |
| `/`                    | `769750dd601daa722f446aebb6633507d930173ffbf9a872680b42fa78c7a092` |
| `/probe.js`            | `9eb641d34dce25f8dcbc55ace3597ff1f16b67f60bad268dcc8257a473850b93` |
| `/potty/worker.mjs`    | `355f1077a1af170cdfcf5aad46bc84201774792b29a14f4c31a3e941d9432874` |
| `/potty/unkernel.wasm` | `462be42ae29e3b0797dbb49fd55bf1a092d8b7f31c4dcd781c42038edd52d61b` |
| `/potty/ghostty.wasm`  | `88a0576be140e0e2202b8308973f72dc4a218a0802f3223593fadcb816a2101b` |

## Earlier attempts and failure checks

Two attempts stopped during the control period. Their data is excluded.

- On `331f780` the operator cancelled all ten jobs to add continuous
  output checks. A final burst alone could otherwise hide a stall.
- On `48bb857` the command session exited with status 143. The coordinator
  disappeared and ten detached jobs remained. The verified job groups
  were stopped. None of the 130 tracked processes remained active.
  The cause of the coordinator exit was not established.

[The fix](https://github.com/frangonf/potty/pull/275) makes each job watch
its coordinator connection. In separate three-job exercises, both killing
the coordinator and cancelling normally left zero active processes among
36 tracked per exercise. Normal cancellation also marked three queued
jobs cancelled. Breaking the guest drain marker in a separate fixture
retained all 12 key measurements in a failed partial report while the
host completed.

## Combined checks

The long run above used the SDK revision alone. A separate local check
combined [#258](https://github.com/frangonf/potty/pull/258),
[#273](https://github.com/frangonf/potty/pull/273),
[#254](https://github.com/frangonf/potty/pull/254),
[#255](https://github.com/frangonf/potty/pull/255) and
[#275](https://github.com/frangonf/potty/pull/275) on
`59d0ffaefa0c2dca9bcd3d4b03696393e320c284`. All 120 orders produced tree
`736755300d8e46980d35fbd690eabdd9c7ff2185`. That tree passed 748 tests in
`pnpm coverage`, nine separate verifier tests, 55 generated tests at
scale 100 with seed `20261230`, 800 two-tab IndexedDB traces, project and
workflow checks, PTY probes and the client suite. The emitted Node code
measured 71.74% line, 90.25% branch and 86.99% function coverage.
The packed consumer ran at 1,280 and 360 CSS pixels. The [earlier integration assessment](https://github.com/frangonf/potty/blob/bebbb2c6bda2815cfdeba824032f638819b8bc03/reports/acceptance/2026-12-30-integration.md#external-sdk-integration)
records the separate mutation results.
