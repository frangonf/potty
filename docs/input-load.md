# Terminal input regressions

Use the [development toolchain and Chromium setup](development.md#toolchain)
and follow [testing safety](testing-safety.md). Both checks use disposable
browser contexts and synthetic data. They require no installed editor, real
project, saved browser profile or external network service.

## Loopback acknowledgements

```sh
pnpm build:runtime
node testbench/input-load.ts --smoke
node testbench/input-load.ts
```

The smoke profile types 60 keys. The full profile types 8,520 keys and
requires at least 17,000 real input requests. This crosses the 16,377
successful requests observed in the [December investigation](../reports/acceptance/2026-12-29-linux-rc.md#failure-investigation-and-next-decision)
of [#72](https://github.com/frangonf/potty/issues/72). The historical count
can differ across browsers. [#205](https://github.com/frangonf/potty/pull/205)
changed the web client to read each input reply.

The runner creates a guarded foreground manager and a clean shell in a
fresh test fixture. It opens the standalone web client on loopback. Playwright
presses one key at a time in a repeating alphabet. A page probe counts
requests, responses and completed `arrayBuffer()` reads by the app. It
does not consume bodies for the client. Each release must be acknowledged
before the next key. The shell checks every character and prints a counter.

Every 30 keys the runner checks the accessible counter, waits for an animation
frame and changes the viewport. The grid must change and match the manager's
dimensions. The same session and process must remain attached. The final
detach must release control. Missing acknowledgements, unexpected counts,
page errors, changed identity and failed cleanup fail the run.

See `.potty-dev/run-*/reports/input-load.json` for the revision, environment,
profile, last stage, progress and input counts. The report omits process
IDs, launch links, paths, terminal contents and exception text. Only a
successful command with stage `complete` passes. The runner allows ten
seconds per key and closes the page after five minutes. It measures request
handling. Run the separate [soak](soak.md) for output load, per-key frame
latency and memory recovery.

## Profile Chromium

When the same browser memory trend appears in two timed runs, compare it
with a fast run on the same revision.

```sh
pnpm build:runtime
node testbench/input-load.ts --profile
```

The `samples` array in `input-load.json` records process RSS in KiB, heap
sizes in bytes and document, node and event listener counts. The probe
samples before typing, every 1,200 keys, after the last key and after
detach. Each point includes measurements before and after requesting
garbage collection in the page. It uses no heap snapshots or response
contents. Use `--smoke --profile` to check the probe with 60 keys.

Compare the renderer, main process, GPU and other processes with the
[timed soak](soak.md). Look for sustained increases in live heap size,
backing storage or node counts. RSS also includes native allocations
and shared pages. A flat heap cannot explain all browser growth. This
diagnostic changes timing and collection. Keep it separate from the
acceptance measurements.

## Guest keyboard and handoff

```sh
pnpm build:runtime
node --test testbench/guest-shutdown.test.ts testbench/guest-pty-properties.test.ts
pnpm bench:workspace
```

The workspace check types a 150-character command plus Enter with
`keyboard.type` and `keyboard.press`. It holds only the real worker's key
replies. After resuming it checks all 302 events in order and the actual
shell result. A separate burst on that disposable guest must display a
queue refusal. The runner closes that page before the other workspace checks.

The Node tests exercise [guest queue limits](../packages/session/README.md#browser-linux),
stalled replies, failed delivery and handoff. Fixed-seed schedules drive the
PTY provider with the real terminal engine and a synthetic byte stream.
They cover controller and observer changes, key encoding, output while
detached, resize, write pressure and exit. `pnpm bench:clients` includes the
workspace check and the short loopback profile.

Use the [offline guest soak](soak.md#offline-unkernel-guest) to keep typing
into one guest PTY during sustained output on another. It checks decoded
primary and alternate screens as well as worker cleanup and memory.
