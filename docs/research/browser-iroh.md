# Should Potty use a standalone Iroh transport for browsers?

**Proposal for review.** Keep the [guest demo](../../examples/iroh/README.md)
on its configured relay by default. Measure it now while developing the
WebRTC transport independently. Make Potty the first external consumer
only after [Stage 1](README.md#stage-1--browser-to-browser) passes.

Can two developers transfer a file between browser guests with less
relay traffic while keeping interactive messages responsive? The
standalone app isolates transport costs. The guest demo adds Linux,
service authorization and real TCP traffic. Neither experiment requires
host shell access or changes the release plan.

## What the first test tells us

An independent prototype ran Iroh 1.7.0 in two Chromium 161 contexts on
one Linux machine. Each trial sent a 1 MiB file and small request/reply
probes on separate QUIC streams. The clean WebRTC run used no Iroh relay
bytes. The impaired runs passed the outer UDP packets through a local
test process with a simulated 1,280-byte IPv4 path MTU.

| Added round-trip delay | Probe p95 at 0% loss | At 1% loss | At 3% loss |
| ---------------------- | -------------------- | ---------- | ---------- |
| 40 ms                  | 82 ms                | 134.5 ms   | 234.6 ms   |
| 80 ms                  | 157.7 ms             | 257.7 ms   | 370.5 ms   |

All six transfers passed the digest and duplicate checks. At 1% and 3%
loss, probe latency exceeded the provisional budget of twice the added
delay plus the loopback relay p95 (16.2 ms). The busier tab's main
thread used 25.5% of a core on the clean direct run and 0.8% on the
loopback relay. This exceeded the 15 percentage point CPU allowance.
Each condition ran once. The relay had no added impairment and only
15 probes. These observations justify another comparison on matched
links. They do not establish which path is faster on real networks.

After a forced interruption the driver reopened both endpoints on the
relay and resumed from an acknowledged file offset. A live TCP flow
has no such checkpoint. Never retry guest writes automatically.

## What belongs in the standalone library?

Develop a Rust crate and a small browser adapter in a separate
open-source project. Its first example must build and run without
Potty or Unkernel. Pin Iroh while its custom transport API is
experimental. Build the crate into the caller's WASM module so the
caller retains one endpoint and key.

| Owner           | Responsibility                                                                                                             |
| --------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Browser adapter | Manage the WebRTC channel on the window. Limit bytes in flight across the worker's `MessagePort` and report the ICE route. |
| Transport crate | Exchange packets with Iroh. Report the active path, byte counts, queue drops and closure.                                  |
| Calling app     | Verify the peer, obtain consent, configure the relay and any ICE servers, authorize services and decide when to reconnect. |

Replace the test driver's in-memory signaling with a separate control
stream over the paired Iroh relay connection. Both peers must approve
address disclosure before ICE gathering. Bind offers and answers to
that authenticated peer and attempt. Reject stale or mismatched offers.
Exclude addresses, keys and signaling contents from diagnostics.

Test denied consent, stale signaling, a stalled worker and teardown
in the standalone example. Require zero ICE gathering on denial, bounded
queues under load and no packets after close. Repeat the matrix with
comparable impairment on both paths, then test two devices behind
separate NATs and with UDP blocked. Set budgets before running.
Measure signaling separately, count TURN as relayed and verify recovery
on a mid-transfer cut. If responsiveness still fails, compare the
[application data channel alternative](README.md#stage-1--browser-to-browser)
before expanding the library API.

## Try it in Potty

1. **Establish the relay baseline now.** Run `pnpm bench:iroh` and use
   the existing `get` transfer in `pnpm demo:iroh`. In the first demo
   change, report the actual route, time to first byte, throughput and
   relay payload bytes. Keep pairing, the file and the flow limits fixed.
2. **After Stage 1, try a pinned library revision.** Add an experimental
   **Try direct** choice beside **Relay only** in the [demo](../../apps/workspace/src/iroh.ts).
   Verify that relay-only mode creates no `RTCPeerConnection`. Show the
   observed route independently of the requested mode. If negotiation
   fails, explain why and offer the configured relay for a new connection.
3. **Preserve guest authorization.** The [Rust listener](../../examples/iroh/src/lib.rs)
   currently admits only relay arrivals. Admit a custom path only for the
   approved attempt. On either path verify the authenticated endpoint ID
   and port-specific protocol before opening guest loopback. Keep the
   [guest adapter](../../packages/session/src/iroh.ts) restricted to one
   peer and one port. Stop must revoke access and close both paths.
4. **Compare the same workload.** Repeat the [guest checks](../../testbench/iroh-smoke.ts)
   on both paths, including denied peers, wrong ports and eight slow
   concurrent downloads. Cut a direct flow. Require visible failure,
   zero duplicate requests and a successful fresh `get` over the relay.

Try WebRTC in a [paired preview](README.md#can-paired-tabs-share-a-branch-preview-without-a-staging-server)
only if every authorization and transfer check passes, direct traffic
reduces relay payload and the agreed latency and CPU budgets hold.
Otherwise retain relay-only guest networking. Evaluate browser-to-native
connectivity separately under [Stage 2](README.md#stage-2--browser-to-native).
