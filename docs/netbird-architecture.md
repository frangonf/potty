# NetBird integration decision

Use Unkernel’s socket backend for the shipping browser integration. Keep
the packet tunnel as an isolated capability test until the peer has a
supported packet interface. This lets a web application use NetBird
without starting Linux, and lets Linux use the same client without
depending on Potty’s terminal UI.

| Responsibility                                                              | Owner                                                             | Lifetime                              |
| --------------------------------------------------------------------------- | ----------------------------------------------------------------- | ------------------------------------- |
| Enrollment, encrypted identity, overlay sockets, DNS policy, exit selection | [@potty/netbird](../packages/netbird/README.md)                   | One client, one dedicated WASM worker |
| TCP flow control, UDP boundaries, ping, opt-in guest publishing             | [@potty/unkernel-netbird](../packages/unkernel-netbird/README.md) | One backend per VM                    |
| Image validation, Linux boot, PTYs, VT processing and guest teardown        | [@potty/session/guest](../packages/session/src/guest.ts)          | One guest worker                      |
| Forms, status and terminal views                                            | [React workspace](../apps/workspace/src/netbird.tsx)              | One page                              |

A borrowed client can serve multiple trusted guests. Its owner closes it
after all consumers finish. The Potty workspace creates an owned peer per
guest. All shells in that guest share its network access. The API carries
socket bytes and control messages independently of terminal traffic. A
saved peer restores a network identity. Cross-device shell continuity
still needs a long-lived session owner, such as the Node sidecar.

## Comparison with Unkernel Tailscale

The [pinned Tailscale client](https://github.com/pithings/unkernel/blob/v0.3.0-261211-8c60aa6/js/core/tailscale/client.ts)
implements [NetTunnel](https://github.com/pithings/unkernel/blob/v0.3.0-261211-8c60aa6/js/core/net.ts).
It can claim IP destinations, process packets, return inbound packets and
supply name and exit DNS information. Unkernel supports rewriting the
guest address and configuring a guest-owned tunnel address.

The [NetBird v0.86.0 embed client](https://github.com/netbirdio/netbird/blob/238c80ebf915cd3492dd06eac0d2db18592d8590/client/embed/embed.go)
owns a userspace network stack and exposes dial and listen operations.
The guest keeps its virtual Ethernet address. The adapter opens an overlay
socket per flow. A published TCP port accepts authorized overlay
connections and connects to an explicitly mapped guest loopback port.
A private DNS rule requires a resolver and suffix. The adapter does not
automatically import a tenant's managed DNS settings.

The version-specific [device login and route helpers](../packages/netbird/extension)
compile inside the pinned upstream tree in a disposable build directory.
They access internal APIs. A NetBird update must check these helpers,
the Go toolchain and the two-peer lab before changing the pin. The
standalone SDK and adapter expose no internal Go types.

## Packet experiment

Run `node --test testbench/unkernel-tunnel.test.mjs` in the development
shell. The [probe](../testbench/unkernel-tunnel.test.mjs) boots real Linux,
resolves a synthetic name through the tunnel, observes the rewritten
source on an echo request and returns a synthetic reply. A second request
has no route. The test verifies that the backend receives neither DNS
nor ping fallbacks and that closing the stack detaches the receiver.
No packet leaves the process. This tests the Unkernel side only.

A real NetBird tunnel would need an API for sending and receiving IPv4
packets with policy enforcement, route and MTU updates, revocation,
backpressure and termination. The pinned embed API lacks that pair of
packet operations. Reconsider the adapter once that contract exists.
Before enabling packet mode require the existing exit withdrawal, DNS
isolation and TCP tests plus packet loss, fragmentation, reconnect and
guest reset coverage. Keep the socket interface for non-Linux consumers.

See the [private integration proposal](unkernel-proposal.md) and
[measured browser path](netbird.md#measure-the-browser-path).
