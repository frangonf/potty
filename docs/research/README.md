# Experiments behind the roadmap

Start with the smallest test that could change a [roadmap](../../ROADMAP.md)
decision. Record the Potty revision, pinned dependency, fixture, comparison,
failure cases and conclusion in the linked issue. Use the
[test isolation rules](../testing-safety.md). The experiments below are proposals.

## Can two people reproduce a failure without sharing a machine?

For [1.1](../specs/reproduction.md), compare written setup steps with one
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

Start [1.2](../specs/browser-workspaces.md) with one
[IndexedDB transaction](https://developer.mozilla.org/en-US/docs/Web/API/IDBTransaction)
per saved revision. Test rollback and two tabs writing the same revision.
Compare the [origin private file system](https://developer.mozilla.org/en-US/docs/Web/API/File_System_API/Origin_private_file_system)
only if copying file contents dominates save time or memory. Measure both
with the same bytes. Exercise [quota exhaustion and eviction](https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria)
and make data loss visible. A local save cannot guarantee a backup.

[Unkernel](https://github.com/pithings/unkernel#save-and-restore-a-machine) also documents whole-machine
snapshots and disk forks. Potty's [locked build](../../pnpm-lock.yaml)
(`0.3.0-261211-8c60aa6`) exposes `snapshot()` but its `SnapshotOptions`
does not declare upstream's `forkDisks`. Recheck the installed types and
browser behavior before depending on it. If users need to resume a running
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

- **Share a bug report.** After 1.1, test a local attachment with a second
  developer on a real, sanitized failure. Continue if they reproduce it with
  fewer manual steps and no extra project access.
- **Run a Markdown example.** Start with a static preview of a reviewed
  recipe and a separate run button. Compare time to a correct result against
  copying the commands. Opening a document must launch nothing. Consider an
  Obsidian adapter only after the standalone flow works.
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
for [1.4](../specs/terminal-continuity.md). Measure time and manual steps to
regain control. Test stale manager identity and revoked access first.
Consider another transport only for a documented failure of the baseline.
Changing how the screen travels cannot recover a dead process.

## Can two browser tabs on different devices connect directly?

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
