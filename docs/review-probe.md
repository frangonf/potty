# Check a compiled review in an offline browser

The optional [compatibility probe](../testbench/review-compat-probe.ts) checks
one compiled `.potty` file against a reviewed Linux image in a fresh,
sandboxed Chromium process. It starts the review services, repeats their
readiness checks and opens the first application document on a disposable
display origin. It reports a single line of JSON and exits.

**Run this like an untrusted build.** A passing probe executes the submitted
backend and frontend. Use a disposable, unprivileged Linux runner without
credentials, other workloads, private services, host mounts or network
egress. Allow loopback for the temporary bootstrap. Give the runner CPU,
memory, disk and process limits and an outer job deadline. Keep the
[trusted publisher](review-ci.md#what-gets-trusted) separate. Never give
the probe a publication key, bot token, deployment role or write access to
the trusted checkout. Browser controls and a temporary home provide
additional isolation inside this runner.

## Prepare a trusted installation

Before disconnecting the runner, prepare a reviewed Potty checkout with
the [locked toolchain](development.md), installed dependencies, built SDK,
a compatible Chromium headless shell and the guest images you support.
Use a read-only installation with a fresh writable `.potty-dev/` scratch
directory. Do not mount the PR checkout. The only build input needed by
the probe is the compiled file.

```sh
pnpm build:sdk
export POTTY_BRANCH_BASE="$(nix-build --no-out-link nix/branch.nix)"
export POTTY_FASTAPI_BASE="$(nix-build --no-out-link nix/branch.nix --argstr backend fastapi)"
```

Only the selected runtime's image directory is required. Set `CHROME` to
the approved headless executable or use the shell already installed for
the pinned Playwright version. Chromium's process sandbox must work.
The probe checks the local image against a reviewed size and SHA-256
profile. It will fail if the image is absent or unrecognized. It never
builds or downloads dependencies.

## Run one isolated check

From the trusted Potty root, supply an absolute, canonical file path,
an expected lowercase SHA-256 from the build handoff and the expected
runtime, either `node` or `fastapi`. Compare the result against the same
digest during publication. A digest supplied by the build alone can
identify the bytes but cannot authenticate their author.

```sh
node testbench/review-compat-probe.ts \
  --artifact /work/incoming/review.potty \
  --sha256 "$EXPECTED_SHA256" \
  --runtime node \
  --timeout-ms 120000
```

Use a regular single-link file up to 64 MiB. The optional time budget
defaults to 120,000 ms and accepts whole milliseconds from 1 to 300,000.
The driver closes Chromium at the deadline, including during guest startup.
Budget additional time for process launch and cleanup in the outer job.
Run each artifact in its own job so a failed environment cannot retain
another job's browser or files.

Exit code 0 requires `status: "passed"` and `phase: "complete"`. A failed
check exits 1. Treat missing, malformed, timed-out or mismatched reports
as unverified. Keep reports from an untrusted job advisory. They never
authorize publication, storage paths, access controls or changes to
the trusted site's configuration.

| Report field                          | Meaning                                                                                         |
| ------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `version`, `protocol`                 | Report schema version 1 and validated artifact protocol version                                 |
| `sha256`, `bytes`                     | Verified artifact identity and length                                                           |
| `runtime`, `imageSha256`              | Approved profile and verified image identity                                                    |
| `services`, `checked`, `healthChecks` | Active service count, completed rechecks and number with explicit health paths                  |
| `developmentSkipped`                  | A development-only service was omitted in compiled review mode                                  |
| `startupMs`                           | Browser artifact ingestion through guest readiness and attachment                               |
| `readinessMs`                         | Repeat checks for all active services in dependency order                                       |
| `documentMs`                          | Isolated display bootstrap through the first nonempty application document                      |
| `durationMs`, `cleaned`               | Total driver time including cleanup and whether process, listener and scratch cleanup completed |

A failure can stop before later fields are available. The phase identifies
`input`, `digest`, `protocol`, `runtime`, `browser`, `startup`, `readiness`,
`document`, `policy`, `timeout` or `cleanup`. The probe does not print
service names, paths, PR output, browser errors or response bodies.
Keep browser debugging, traces and verbose tooling disabled. Timings
include local instrumentation and do not estimate download performance.

## What runs

The driver validates the file and manifest before starting a browser.
Only the trusted SDK and fixed display bootstrap use the temporary HTTP
server on IPv4 loopback. The artifact is delivered once to the owner
page through an intercepted request. Image reads use verified ranges
from the selected local image. No host project tree enters the guest.
The SDK starts an offline guest with no egress device, grants, warm state
or persistent cache.

The SDK starts the compiled services and the probe queries each one
directly. A declared health path requires a successful HTTP response.
Without a health path, a response to GET `/` proves that the listener is
present. Configure explicit health endpoints for stronger checks. Make
them safe to repeat. The runtime can poll them before the probe rechecks
them.

The trusted display registers its worker before any application document
is released. The driver switches the browser context offline and closes
the loopback server. The remaining trusted script and runtime ranges are
served from memory. The app must load an HTML document and show text or
a visible graphical or form element within ten seconds of display
readiness. No app strings or screenshots are exported. Success covers
this initial view only. It cannot establish that the submitted program
is safe, that later interactions work or that the program is correct.

## Reproduce the synthetic checks

The default tests reject malformed inputs, bad digests, unsupported
runtime selections, unrecognized images, links and oversized files
without starting a browser. Run the optional suite in the prepared
unprivileged installation. Supplying `POTTY_FASTAPI_BASE` also exercises
the compiled Field notes FastAPI fixture.

```sh
node --test testbench/review-compat-probe.test.ts
POTTY_PROBE_BROWSER=1 node --test testbench/review-compat-probe.test.ts
```

The browser cases cover an independently started two-service guest, a
process that exits, a health endpoint that stops succeeding, a hung
backend, a blank document and a request outside the display asset list.
The successful frontend reads its data from the guest after the browser
has gone offline. The tests verify sanitized output and run a healthy
guest after failures.
