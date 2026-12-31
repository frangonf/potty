# Experiments behind the roadmap

Start with the smallest test that could change a [roadmap](../../ROADMAP.md)
decision. Record the Potty revision, pinned dependency, fixture, comparison,
failure cases and conclusion in the linked issue. Use the
[test isolation rules](../testing-safety.md). The experiments below are proposals.

## Can two people reproduce a failure without sharing a machine?

For [reproducible execution](../specs/reproduction.md), compare written setup steps with one
reviewed bundle. Give the recipient only the selected inputs and a compatible
installation. Measure time to the same failure, follow-up questions and
unexpected files disclosed. Require the passing control in both paths.

Try a fresh Unkernel `MemoryFs` at `/work` in the
[guest worker](../../packages/session/src/worker.ts). Populate it from verified
bytes before launch. Compare a fixed list of in-memory files with streaming
bytes into a helper process. Check binary round trips, cancellation and
whether a guest can reference anything outside the supplied set through
the mount. Avoid mounting any real directory. See
[Unkernel's file interfaces](https://github.com/pithings/unkernel#mount-host-files).

## What should survive a browser reload?

Start [persistent browser workspaces](../specs/browser-workspaces.md) with one
[IndexedDB transaction](https://developer.mozilla.org/en-US/docs/Web/API/IDBTransaction)
per saved revision. Test rollback and two tabs writing the same revision.
Compare the [origin private file system](https://developer.mozilla.org/en-US/docs/Web/API/File_System_API/Origin_private_file_system)
only if copying file contents dominates save time or memory. Measure both
with the same bytes. Exercise [quota exhaustion and eviction](https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria)
and make data loss visible. A local save cannot guarantee a backup.

[Unkernel](https://github.com/pithings/unkernel#save-and-restore-a-machine) also documents whole-machine
snapshots and disk forks. Potty's [locked build](../../pnpm-lock.yaml)
(`0.3.0-261211-8c60aa6`) exposes `snapshot()` without `forkDisks`. Upstream
`main` added in-memory copy-on-write disk forks (`snapshot({ forkDisks })`,
`pithings/unkernel#128`), and persistent copy-on-write disk branches are
proposed in `#404`. Recheck the installed types and browser behavior on the
next published release before depending on `forkDisks` for in-memory
checkpoints or preview database resets, while keeping selected-file IndexedDB
workspaces separate from whole-VM snapshots. If users need to resume a running
program, compare snapshot size, restore time, peak memory and incompatible
image handling against a fresh boot. Use a disconnected synthetic guest.
Memory may contain secrets. Keep checkpoints out of shareable bundles.

### Can an offline shell branch from one checkpoint?

Run `node testbench/checkpoint.mjs` from the development shell. This
standalone probe parks one synthetic guest with a detachable PTY. It copies
a single memory-backed file at the snapshot boundary. Two sequential
restores keep the same shell PID, working directory, guest temporary file
and variable set through the PTY. Adding 2 and 3 to the saved value 40
must yield 42 and 43 independently. A control restore gives the same
mount a different file and checks that the resumed process sees it.

On Linux x64 with the locked Unkernel image and Node 26.15.1, a single
192 MiB guest produced a 16,320,394-byte snapshot. One run took 119 ms to
save and 318 and 380 ms to restore and finish the two branches. A separate
Chromium 161 worker experiment also resumed both branches. These timings
are observations from a busy development machine.

The control demonstrates that the application must bind and restore
external file bytes alongside the machine snapshot. Potty's normal guest
PTYs and Ghostty screen state still need their own recovery design. Keep
the experiment separate from browser file history and shared cases. It
runs entirely in memory and accepts no user files or saved snapshots.

## Which workflows are worth building?

- **Share a bug report.** After validating reproducible bundles, test a local attachment with a second
  developer on a real, sanitized failure. Continue if they reproduce it with
  fewer manual steps and no extra project access.
- **Run a Markdown example.** The [standalone reader](../../examples/markdown/README.md)
  previews a bounded sort example, runs only on approval and exports a
  verified sort bundle. Compare time to a correct result with copying the
  commands in a disposable browser guest. Keep Obsidian separate until the
  standalone flow has evidence from a reviewer.
- **Embed a playground.** Give an independent app the
  [browser SDK](../../packaging/SDK.md) and an offline guest example.
  Verify it can run, reset and dispose of the example twice without a host
  shell, leaked workers or private gateway links.
- **Review agent work.** Compare a [reviewed patch and independent check](../specs/agent-collaboration.md)
  with watching a recording. Count incorrect acceptances on a forged success
  message and a changed test. Stop if the reviewer accepts either.

## Does cross-device access need a new transport?

Use the [existing tunnel](../../packages/session/README.md#connect-a-separate-app-or-device)
and [OpenSSH local forwarding](https://man.openbsd.org/ssh#L) as the baseline
for [terminal continuity](../specs/terminal-continuity.md). Measure time and manual steps to
regain control. Test stale manager identity and revoked access first.
Consider another transport only for a documented failure of the baseline.
Changing how the screen travels cannot recover a dead process.

## Can two browser tabs on different devices connect directly?

See the [browser Iroh proposal](browser-iroh.md) for early measurements,
the standalone library boundary and the first test in Potty's guest demo.

Keep this standalone, with no Potty packages, terminal access or release
dependency. Before gathering ICE candidates, explain that a direct
connection can reveal network addresses, including the public IP seen
by STUN, to the paired peer. Require both peers to opt in. Keep relay-only
mode available and omit addresses and candidate details from reports.

### Stage 1 · Browser to browser

Use two ordinary browsers without a helper. Send synthetic interactive
messages alongside a file. Compare the standard Iroh relay with Iroh
packets over an unordered WebRTC data channel with retransmits disabled.
Keep peer identities and inputs fixed. Set latency and CPU budgets against
the relay baseline before comparing results.

- Compare a clean LAN with separate NATs and a UDP-blocked path. Vary
  round-trip time and loss (0%, 1%, 3%). Include a 1,280-byte path MTU.
  Check whether a 1,200-byte QUIC Initial arrives. Measure SCTP
  fragmentation, drops and stalls under competing congestion controls.
- Record time to first message, p95 interactive latency during transfer,
  throughput and relay bytes. Separate signaling from payload and count
  TURN as relayed. Verify the selected route at both ends.
- With `RTCPeerConnection` on the window and Iroh in a worker, measure
  main-thread CPU and event-loop delay while moving packets through
  `MessagePort`. Compare with the idle page and the relay run.
- Interrupt the direct path mid-transfer. Verify recovery over the Iroh
  relay, the file digest and zero duplicate messages. Record any pause.

If tunneling QUIC misses the MTU, loss or responsiveness targets, compare
sending application messages directly over `RTCDataChannel`. Authenticate
the channel against the paired Iroh endpoint IDs and retain relay fallback.

### Stage 2 · Browser to native

Advance only if Stage 1 reduces relayed payload on a verified direct path,
meets the budgets under impairment and passes the recovery checks. Repeat
with a native Iroh peer using [str0m](https://docs.rs/str0m/) as a custom
transport for the QUIC test. Check whether the Node bindings expose the
required hooks before relying on them. Compare with the relayed
[host handoff](../specs/terminal-continuity.md#optional-iroh-comparison)
before proposing any Potty integration.

## Can a CI artifact run as an ephemeral full-stack branch preview?

Test whether a real web application built once in CI can run interactively
in a reviewer's browser tab with no backend runtime infrastructure. Keep
the guest offline by default. Do not run Vite bundling, typechecking or
package installation inside the tab.

### Prototype on `main` (first fixture: Hono + React + SQLite)

The [first fixture](../../examples/branch/README.md) is implemented on `main`
(`packaging/branch.mjs`, `packages/session/src/app.ts`,
`apps/workspace/src/branch-sw.ts`). It bundles a Hono server, compiled React
assets and seeded SQLite data (`node:sqlite`) onto an ARM64 Node-on-Alpine
image (`nix/branch.nix`).

- **Isolated-origin preview tab:** The preview's static host serves compiled
  `dist/` files directly (visible in 0.13 to 0.14 s on loopback) while Linux
  boots. A Service Worker on the separate preview origin intercepts only
  manifest-declared `backend` paths and relays HTTP requests over a
  `MessagePort` to `workspace.app.serve(port)` in the Potty tab, which calls
  guest loopback on a fixed host and port. The app cannot read Potty's
  local storage. Its content policy blocks cross-origin fetches. Navigation
  and WebRTC remain outside that restriction.
- **Measured results (Chromium 161, 1 CPU, 384 MiB):** First API data took
  3.4 to 3.5 s on loopback (target 5 to 10 s), in-memory restores took
  75 to 96 ms (137 to 152 ms in CI; target under 1 s), API latency was p50
  9 ms / p95 23 to 28 ms (target under 50 ms), and guest memory stayed at
  37 to 39 MiB of 367 MiB.
- **Cold download.** Host compression reduced the first transfer from
  64.65 to 54.15 MiB. Zstandard inside EROFS and a digest-matched profile
  of Node startup reads reduced it again to **32.71 MiB**. All six
  [fresh Chromium runs](../../examples/branch/README.md#guest-image-comparison)
  showed data in **7.95 to 7.96 s** on a shared Linux host at a simulated
  50 Mbit/s. A separate run during other local builds took 13.66 s
  for the same transfer. Run the benchmark alone when evaluating latency.
- **Keep cookie sessions unsupported.** In the Node fixture, a Chromium 161
  fetch with credentials enabled sent no browser cookies to the guest.
  Neither its ordinary nor its `HttpOnly` response cookie entered the browser
  jar. The check passed across three resets and a fresh guest. Browser
  cookies can still span ports and survive a guest reset. See the
  [hosting limits](../../examples/branch/README.md#scope-and-limits).

### Compare a base build with a synthetic PR

The [Field notes comparison](../../examples/branch/README.md#compare-two-field-notes-builds)
runs two offline Node guests in separate Chromium contexts. The image,
React client and seeded database match. One server changes the validation
limit. Both saved 199 characters. At 200, the base saved a fifth note and
the candidate returned HTTP 400. Resetting the base restored its three
seed notes. A fresh read in the candidate still returned four. The local
HTML report records the responses and build hashes without scripts.

### Second fixture with FastAPI, React and SQLite

The [Python fixture](../../examples/branch/fastapi.md) uses the same
compiled React page and seed database. FastAPI and Uvicorn run on guest
loopback. Nix supplies their pinned ARM64 packages. The static hosts serve
neither the API nor the package inventories. The Node and Python disk read
profiles are tied to the exact image digest.

Three shaped Chromium starts transferred 27.41 MiB and showed data in
16.56 to 19.79 s. All three missed the 10 s target. Six in-memory restores
took 102 to 143 ms and the two loopback API p95s were 27.7 and 32.8 ms.
After normalizing the guest disk, a fresh start took 15.51 s for 29.01 MiB.
A [separate probe](../../examples/branch/fastapi.md#separate-guest-imports-from-transfer)
held the image in memory. FastAPI imports took about 8.4 s and the whole
Python command took 12.80 to 12.97 s. Keep the fixture private and retest
the guest runtime before expanding it.

### Open experiments

1. **Repeat the cold-start check after updates.** Rebuild the startup
   profile for a new image. Recheck how the next published Unkernel's
   dual-ISA `unkernel.wasm` size affects transfer and first data.
2. **Close preview runtime gaps:**
   - **WebSockets:** evaluate Unkernel's exported guest WebSocket client
     (`pithings/unkernel#172`) and the shim pattern in upstream `servePreview`
     (`#376`) once published, while keeping Potty's **separate isolated
     preview origin** rather than registering the preview Service Worker on
     Potty's own origin.
   - **Disk forks.** Repeat the fixed comparison with writable overlays
     when a published build supports `snapshot({ forkDisks })` (`#128`).
     Check that neither side sees the other's writes or resets.
   - **Portability & distribution:** test non-Chromium browsers, complete the
     guest-image license review before hosting builds, and track native
     `x86_64` CI artifact execution once dual-ISA Unkernel (`#100`) is
     published (plus `/dev/kwprog` `#470` or host-accelerated JS `#233` if
     emulated server latency limits heavier apps).
3. **Database choice.** Keep SQLite for these fixtures. If a reviewed
   workload needs Postgres, compare PGlite and a minimal guest daemon on
   the same cold-start, memory and reset budgets.

## Can interactive CLI and TUI checks emit live failure previews?

The [Dispatch comparison](../../examples/ratatui/README.md) runs two builds
of a real Ratatui program in independent offline ARM64 guests. The
[scenario runner](../../packages/session/src/scenario.ts) waits for both
views to show the selected job at each of four steps. The
[comparison](../../packages/protocol/src/screen-diff.ts) checks cell styles,
text, cursor, screen dimensions and terminal modes. Linked input lets a
reviewer continue from the last step. CI also saves a script-free HTML
review with highlighted cells, both binary digests and the first difference.
The fixture changes the result of exit 7 from Passed to Failed on row 8.

The offline review was byte-identical across three Chromium replays of the
same pair locally. That checks the fixture. The remaining experiment is to
compare time to diagnose a new regression using logs, a screenshot or the
saved review. Record any local rebuilds and synchronization failures.
Keep unmodified x86_64 CI binaries out of this experiment until a published
Unkernel release supports them.

## Can command-boundary checkpoints support time travel and input reduction?

Combine the [checkpoint probe](../../testbench/checkpoint.mjs),
[OSC 133 command boundaries](../commands.md) and
[case reduction](../../packages/session/src/reduce.ts) in a disconnected
synthetic guest.

The [offline command probe](command-checkpoints.md) checkpoints ten
commands, restores two independent branches from command eight and
reduces the failure to two commands and two guest files. It retains up
to three snapshots in memory. See the probe notes for the measurements
and limits. Keep checkpoints out of shared bundles.

Five [Chromium runs](command-checkpoints.md#browser-worker-on-linux-x64)
restored both branches in independent offline guests. The first resumed
results took 34–46 ms. Two deliberately stale captures were refused per
run. The highest renderer RSS sample reached 512.9 MiB while retained
payload stayed below 48 MiB. Keep this in the testbench until a browser
memory budget and a way to synchronize arbitrary writers are established.

Once Potty upgrades to an Unkernel release with
`snapshot({ forkDisks })`, test writable copy-on-write disk overlays
alongside `MemoryFs` mounts.

## Can paired tabs share a branch preview without a staging server?

The [paired branch lab](../../examples/branch/PAIRED.md) shares guest
port 3000 through the [local Iroh relay](../../examples/iroh/README.md).
The two tabs explicitly pair by endpoint ID. The receiver opens an
isolated preview without booting another Linux guest. A browser check
measures first paint and first data, tests the port and peer restrictions,
and interrupts live streams when the publisher stops or closes the tab.

The check uses separate browser contexts on one machine. Remote devices
and native clients remain untested. Repeat over WebRTC only after
[the guest comparison](browser-iroh.md#try-it-in-potty) passes.
