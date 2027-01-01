# Measuring the Field notes review

The [startup harness](../testbench/review-startup.ts) drives the actual
review UI in headless Chromium. It accepts only the local synthetic Field
notes demo in `dist/review`. It copies that build into a fresh directory
under `.potty-dev` and uses a new browser and loopback server per trial.
The temporary site, home and browser profile are removed on exit.

## Running a trial

Use the [development shell](development.md), the pinned dependencies and
Chromium with WebAssembly JSPI. Point `CHROME` to an existing test browser
if needed. Prepare the demo once before starting measurements. A demo built
with `--peer` also requires the local Iroh relay binary. The benchmark uses
no pairing or network grants.

```sh
pnpm build:sdk
node packaging/review-site.mjs --demo --vite --fastapi
node --test testbench/review-performance-tools.test.ts
node testbench/review-startup.ts --concurrent
```

The default is one Node trial at 50 Mbps with 20 ms of delay per streamed
response. Capture each JSON result separately. Use the same build and an
idle machine for comparisons. Run each command by itself.

```sh
mkdir -p .potty-dev/reports
node testbench/review-startup.ts --trials 3 --concurrent > .potty-dev/reports/node.json
node testbench/review-startup.ts --runtime fastapi > .potty-dev/reports/python.json
node testbench/review-startup.ts --runtime vite > .potty-dev/reports/vite.json
node testbench/review-startup.ts --runtime vite --prepared > .potty-dev/reports/vite-ready.json
node testbench/review-startup.ts --mbps 10 --latency-ms 120
node testbench/review-startup.ts --mbps 100
node testbench/review-startup.ts --mbps 0 --concurrent --soak-seconds 60
```

- `--trials` accepts 1–7 serial trials. Each starts with empty browser storage.
- `--mbps` accepts 0, 10, 50 or 100. Zero selects unthrottled loopback and
  defaults to zero delay. `--latency-ms` accepts 0–500.
- `--prepared` runs [fresh interpreter preparation](review-prepare.md)
  before each Start and before a concurrent fork. Available for Node,
  Vite and FastAPI. `preparationMs` is measured separately. It is included in
  navigation to data and excluded from click to data. For forks, preparation
  bytes precede the fork byte counter. Prepared startup milestones begin
  with file staging because the checks and boot occurred earlier.
- `--concurrent` measures a fork and makes 20 sequential requests per
  environment with both streams running in parallel.
- `--soak-seconds` accepts 0–3600. It samples RSS and one checked API read
  per environment roughly every five seconds after reset or fork. The
  last request can finish after the requested duration.

## Interpreting the report

`source` identifies the artifacts, disk digest, startup profile size in
ranges and optional disk pack size. `trials` holds the individual observations.
`medianMs` summarizes the elapsed times across trials, including the median
of their individual API p95s. A single observation cannot establish a
regression budget.

Each trial opens the review link, starts the environment, changes SQLite
data, resets and stops. It opens the same link again in the existing browser
to measure cache reuse. For Node and Vite it then navigates from synthetic
PR #258 to #257. The projects share the runtime image and have different
artifacts. FastAPI has one example, so `nextReview` is null. The cached run
starts Linux afresh. Check the actual range and pack transfers to see what
the browser reused.

- `navigationToDataMs` starts at host navigation. It includes the artifact
  download, verification, automation delay and mode selection. `clickToDataMs`
  starts on the **Start review** click. Both end after two animation frames
  following insertion of the visible third SQLite row in the isolated
  application. The measurement uses browser timestamps across frames.
  It includes a paint opportunity but cannot measure physical display latency.
- `reset.confirmToDataMs` begins at **Reset environment**, after opening
  the dialog. A fourth, newly inserted note must disappear and the three
  seed rows must reappear in a fresh display. `fork.clickToDataMs` includes
  opening the second display. Both measure the user experience, including
  service and UI work.
- `milestonesMs` records each worker's elapsed time from the click to
  the start of asset checks, kernel boot, file staging, service launch,
  a local reset point, and terminal attachment. Downloads can overlap.
  `restoreAndReadinessMs` measures kernel creation from that private
  reset point through recovery of the service records, before reconnecting
  displays. It excludes closing the old guest and demonstrating that
  requests to the restored services actually work. The separate end-to-end
  reset measure includes both.
- `apiMs` summarizes 40 sequential, uncached GETs to `/api/notes` inside
  the displayed app. Each request includes the browser bridge and JSON
  parsing. Every reply must contain the three seed rows. The p95 uses
  nearest rank. Guest loopback requests have no synthetic bandwidth cap.
- `bytes` counts streamed response bodies released by the development
  server through the automation check for visible data. It includes
  Brotli-compressed assets at their transferred sizes. `bytesBeforeClick`
  is a subset. Disk ranges, a disk pack, the kernel, review artifacts
  including metadata, and other streamed files are reported separately.
  All streamed responses share one decimal Mbps limit. Dynamic config
  and preview bootstrap bodies written directly by the server bypass
  both the counters and delay. Headers, connection setup, DNS, TLS,
  packet loss and upstream traffic are outside this model.
- Memory samples use Chromium process RSS in KiB before navigation, after
  visible data, during requested operations and 500 ms after stopping.
  Shared pages can be counted multiple times. These samples do not
  capture a peak or prove leak freedom. Disposal requires removal of
  guest workers, preview frames, active display registrations and their
  controlled clients. `serviceWorkerTargets` records Chromium debugger
  targets, which can remain visible after unregistration. Cache entries
  count installed runtime blocks and modules. The browser context closes
  after the trial.

Site compilation, CI preparation, copying the fixture and launching
Chromium are excluded. The OS filesystem cache can remain warm across
trials. Record machine load and browser version alongside published results.

## Reference observations on 2026-12-31

Linux x64, Ryzen 5 3600, Chromium 161.0.8219.4, 512 MiB Linux guest.
These are local measurements of the Field notes build before the notebook
redesign. The trial used the demo with Vite and FastAPI installed, with
no public application layers or disk pack. The compiled Node example and
Vite use the same project files. Each row is the median of three fresh
trials at 50 Mbps with 20 ms delay, except for the single Vite observation.
Transfer counts are from the first trial in each row.

| Mode                                 | Cold bytes | First click to data | Navigation to data | Repeat click | VM restore | Reset to data | API p95 |
| ------------------------------------ | ---------: | ------------------: | -----------------: | -----------: | ---------: | ------------: | ------: |
| Node                                 | 34,778,906 |              8.81 s |             9.17 s |       3.55 s |      54 ms |        196 ms |   49 ms |
| Prepared Node                        | 34,811,674 |              0.83 s |             9.50 s |       0.80 s |      49 ms |        196 ms |   52 ms |
| Python                               | 31,210,106 |             17.96 s |            18.30 s |      12.58 s |      44 ms |        163 ms |   21 ms |
| [Optimized Python](review-python.md) | 24,236,141 |             14.95 s |            15.28 s |      12.63 s |      43 ms |        163 ms |   22 ms |
| Prepared optimized Python            | 24,301,677 |              0.85 s |            16.03 s |       0.85 s |      44 ms |        163 ms |   25 ms |
| Vite development                     | 50,700,058 |             20.83 s |            21.22 s |      14.25 s |      59 ms |        5.18 s |   44 ms |

Preparation moves real work before the click. It took 8.31 s on the first
Node visit and 2.80 s with cached assets. The corresponding Python times
were 14.83 s and 10.83 s. Opening a different Node revision took 3.60 s
from click, or 0.82 s with a prepared interpreter. Forking took 3.66 s or
0.83 s, respectively. A fork starts its own kernel and services using the
saved file edits. No memory from a previous user is distributed. For the
unprepared Node run, 503,728 bytes crossed the network on repeat. The
first click took 6.89 s at 100 Mbps (three trials) and 35.34 s at 10 Mbps
with 120 ms delay (one trial).

The 8 s cold and 2 s repeat goals remain open. Track the first, repeat and
prepared cases separately. A sub-100 ms private restore still required
service, view and application work before data was visible. Compare like
builds and repeat measurements before treating changes as regressions.

## Checking resource release

```sh
node packaging/review-site.mjs --demo --vite --fastapi --layers
node testbench/review-series.ts --cycles 10 --grace 45
node testbench/review-series.ts --cycles 10 --grace 45 --terminal
```

The [series harness](../testbench/review-series.ts) checks public layer
reuse and rejects a deliberately invalid layer index in favor of a
verified full download. It starts, opens Files and Terminal, then stops
repeatedly in one document. Each cycle requires zero guest workers and
frames. The harness checks display service worker registrations and
controlled clients, collects memory samples before and after forced
garbage collection, and reports the final idle sample after the
requested grace period in seconds. Use `--terminal` for the same work
without a display. For the diagnostic pair below set `CHROME` to an
absolute path to an isolated test Chromium with its sandbox available.
Both modes use a private debugging pipe and a copy of the demo.

```sh
node testbench/review-series.ts --display-debugger detached --cycles 36 --grace 45
node testbench/review-series.ts --display-debugger attached --cycles 36 --grace 45
```

On the same machine and browser, the first public payload, metadata and
index used 502,814 bytes. The next revision needed 4,028 bytes, including
two HTTP 206 responses totaling 3,582 bytes. The invalid index check fetched
the full 502,368-byte payload. The following renderer RSS figures use MiB
and the post-collection samples.

| Debugger attachment to displays | First stop | Stop 36 | After 45 s idle | Display targets at idle |
| ------------------------------- | ---------: | ------: | --------------: | ----------------------: |
| Excluded                        |        180 |     193 |             175 |                       0 |
| Enabled                         |        182 |     313 |             297 |                      36 |

The detached run checks that a live display has one unattached service
worker target and every stop returns to zero targets. It cannot inspect
the registration from inside that worker. The attached run checks every
registration and its controlled clients directly and found zero active
registrations or controlled clients after each stop. Both runs ended with
one renderer, one document, 491 DOM nodes, 205 event listeners and about
5 MiB of main-page JavaScript heap in use. Debugger attachment materially
changed the observed memory footprint. Keep both controls when investigating
growth and avoid treating the debugger target count alone as a leak test.

In a separate five-minute loopback run, two simultaneous Node environments
answered all 61 rounds of paired checks. Aggregate renderer RSS went from
1,221 to 1,038 MiB across those samples. During the initial burst of 20
requests per guest, API p95 was 80 and 84 ms. This sample provides no
guarantee for other devices or longer sessions.
