# Share Field notes between two tabs

This private experiment uses the [local Iroh relay](../iroh/README.md).
The publisher runs the [branch example](README.md) in browser Linux.
The receiver opens the compiled React page on a separate preview origin.
Only the publisher downloads the Node image, kernel and SQLite bundle.

Use synthetic data and trusted peers on one machine. A grant covers TCP
port 3000, including writes and any replacement service on that port.
The relay can see public endpoint IDs, connection times and traffic volume.

## Try it locally

Use the [development shell](../../docs/development.md#toolchain), the locked
pnpm dependencies and Chromium with WebAssembly JSPI.

```sh
export POTTY_BRANCH_BASE="$(nix-build --no-out-link nix/branch.nix)"
export PATH="$(nix-build --no-out-link nix/iroh.nix)/bin:$PATH"
pnpm build:iroh --lab
node packaging/branch-pair.mjs
```

The first build needs the Rust tools and the crates in
`examples/iroh/Cargo.lock`. The last command builds Field notes and starts
two loopback origins and a disposable relay. It accepts no relay URL.
The ordinary branch preview and Iroh demo still run independently.

1. Open the printed address in two tabs. Select **Publisher** in one and
   **Receiver** in the other. Choose **Start** in each.
2. Exchange the full temporary IDs over a trusted channel. Check both
   before choosing **Pair** in each tab. The first request checks that
   the publisher has authorized this receiver.
3. Choose **Open preview** in the receiver tab. A new tab opens Field
   notes. Add a note, close only the preview tab and choose **Open
   preview** again on the receiver. The publisher's connection counter
   should advance and the note should stay visible. Reloading the top
   page loses the connection to the tab that opened it.
4. Choose **Stop** in the publisher tab. The next request in the preview
   should fail. Stop the receiver to disconnect the preview tab.
   Use Ctrl+C to stop the two sites and relay.

Each start creates a fresh endpoint. Stopping the receiver disconnects
its previews. Only the publisher can stop its guest and discard the data.
To reconnect with fresh IDs, stop and restart both tabs and pair again.
Use the [ordinary preview](README.md#try-it-locally) for a terminal,
server log and snapshot resets.

## What crosses the relay

The endpoints use the existing Iroh WASM module. Only the paired worker
can reach the relay. The browser never offers the preview a relay, peer
key or terminal. The publisher checks the kernel and app digests and keeps
the guest on loopback. Its Iroh listener checks the authenticated endpoint
ID and the port-specific protocol before opening guest TCP over vsock.

The ordinary preview bridge accepts API requests only from the active
app frame. A separate tab on the same origin cannot borrow that connection.
The receiver uses the existing HTTP bridge and Unkernel's `fetchOver` on
one paired Iroh connection per request. The [preview body and queue
limits](README.md#scope-and-limits) still apply. The dialer and publisher
each allow up to 16 live flows. Failed writes are never retried. After a
lost reply, check the guest's data before attempting another write.

Use **Stop** for immediate shutdown. If the tab disappears before its
worker can close the connection, the receiver waits for QUIC to detect
loss. The local lab sends keep-alives after 1.5 s of inactivity and
configures a 6 s transport idle timeout. A suspended tab may lose the
connection. This policy applies only to the loopback preview entry point.
HTTP requests retain the ordinary one-minute idle limit.

The generated `dist/branch-pair/inputs.json` records the optional lab
assets outside both sites. Keep it private with the build. Review the
[branch](../../THIRD_PARTY.md#branch-preview-example) and
[Iroh](../../THIRD_PARTY.md#optional-rust-examples) source and notice
requirements before distribution.

## Verify

After the same Nix and Iroh build steps, run the browser check.

```sh
node testbench/branch-pair-smoke.ts
```

It checks the paired asset inventory and denies access from a separate
preview tab before and after the receiver pairs with a different publisher.
It tests an unpaired publisher, a wrong peer, a genuine Iroh endpoint
requesting port 3001, an approved SQLite write, redirects, a 1 MiB echo,
eight concurrent reads and origin isolation. A modified server archive
must fail before the publisher offers an ID.

The check also opens two streaming responses before stopping the
publisher and repeats this with the publisher's worker terminated
before the tab can shut down cleanly. Both streams must fail. A live
connection held silent for eight seconds must still work. Stopping the
receiver during a stream must disconnect its preview, and its next ID
must have no access under the previous grant.

## Measurements

On 2026-12-29 three checks ran on a shared Linux x64 host using
Chromium 161.0.8219.4 and separate browser contexts. All traffic
stayed on loopback with no simulated bandwidth limit. Each publisher
used one guest CPU and 384 MiB. Measurements are in milliseconds.

| From                     | Until                                      | Run 1 | Run 2 | Run 3 |
| ------------------------ | ------------------------------------------ | ----: | ----: | ----: |
| Publisher Start          | Server ready and ID shown                  |  4852 |  5351 |  4861 |
| Receiver Start           | ID shown                                   |   819 |   857 |   844 |
| Preview frame navigation | First contentful paint                     |    32 |    48 |    44 |
| Open preview             | Field notes heading visible                |   124 |   155 |   132 |
| Open preview             | Third seed note visible                    |   309 |   356 |   327 |
| API request              | Parsed JSON, p95 of 50 sequential reads    |    58 |    70 |    68 |
| Publisher Stop           | Worker closed and both streams interrupted |    39 |    35 |    37 |
| Receiver Stop            | Worker closed and preview disconnected     |   201 |   109 |    93 |
| Forced publisher loss    | Both streams interrupted                   |  7533 |  7583 |  7631 |

The two **Open preview** measurements start after both tabs have
paired. The receiver fetches static files from the preview site and
API data over Iroh. The paired API exceeded the ordinary preview's
50 ms p95 target in all three runs. These results cover a local relay
on one machine. Remote devices and WebRTC remain untested.

With the original transport defaults, closing the tab during two
responses took about 35 s for the receiver to detect in two of three
trials. The other close took 13 ms. The final check forces the worker
to exit before tab cleanup to test the slower path consistently.
