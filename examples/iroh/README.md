# Connect two browser guests over Iroh

This private experiment lets one [Unkernel](https://github.com/pithings/unkernel)
Linux guest reach one TCP service in another tab. The browser runs both
Linux and the [Iroh](https://docs.iroh.computer/languages/wasm-browser)
endpoint. This demo uses a relay for every connection. Iroh encrypts the
stream end to end. The relay can observe endpoint IDs, addresses, timing
and traffic volume.

The [browser Iroh proposal](../../docs/research/browser-iroh.md) describes
how to compare this demo with an optional WebRTC path. The current build
has no direct mode.

## Try it locally

Use the [development shell](../../docs/development.md#toolchain) with locked
dependencies and a Chromium browser with WebAssembly JSPI. Run these commands from the repository root.

```sh
export PATH="$(nix-build --no-out-link nix/iroh.nix)/bin:$PATH"
pnpm demo:iroh
```

The first build downloads the pinned Rust tools and Cargo dependencies.
The command starts a static server and a disposable Iroh relay on separate
loopback ports. No external relay or discovery service is configured.

1. Open the printed address in two tabs. Select **Publisher** in one and
   **Receiver** in the other. Choose **Start** in each.
2. Use **Copy ID** or select the full **Your ID** in each tab. Exchange
   these public IDs over a trusted channel. Check the full value before
   pasting it into **Peer ID** in the other tab.
3. Choose **Pair** in both tabs. Pairing authorizes the ID locally.
   The first download tests whether the other guest is ready.
4. Type `get` in the receiver terminal. Compare its SHA-256 with the
   publisher's. Try it again to open another connection.
5. Choose **Stop** to disconnect, discard that guest and revoke its grant.
   Start a fresh pair to change peers. Press Ctrl+C to stop the local servers.

The publisher uses BusyBox `nc` on guest loopback port 8080 to serve one
random 256 KiB file. The receiver uses `wget` to read
`http://peer.potty.test:8080/file` into `/tmp/received`. Both files live
inside the guests. No host files, terminal input or session tokens are shared.

## Use the session SDK

`pnpm build:iroh` builds the optional site in `dist/iroh/`. It leaves the
native test server out. Serve the whole `potty/` asset directory at
`/potty/` on the app's origin. Ordinary SDK builds omit the Iroh WASM and
loader. Serve WASM as `application/wasm`.

In a trusted app, run this once per tab. Use the same relay origin and port
on both sides. Choose `publish` only after deciding which service to expose.

```js
import { createGuest } from '@potty/session/guest'

const guest = await createGuest({
  iroh: { mode: 'dial', port: 8080, relay: 'https://relay.example.org' },
})
// Show guest.iroh.id and obtain the other tab's verified endpoint ID.
await guest.iroh.pair(verifiedPeerId)
// Use the guest normally, then close the endpoint and all guest sessions.
await guest.dispose()
```

Use a trusted HTTPS relay with a browser-accessible `/ping` check and
`/relay` WebSocket endpoint. Allow both its HTTPS and WSS origins in the
worker's `connect-src`. HTTP is limited to a loopback page using a
127.0.0.1 relay. Keep credentials, paths, query strings and fragments out
of relay URLs. Review [distribution requirements](../../THIRD_PARTY.md)
before hosting the build.

## Scope and limits

- Each guest worker creates a fresh key in Rust WASM, outside guest Linux.
  It uses Iroh's minimal preset and exactly one configured relay.
  The SDK exposes the public ID and permits one pairing until disposal.
- The receiver resolves only `peer.potty.test` to `198.18.0.1` and allows
  only that synthetic address and selected port. There is no host DNS,
  Internet fallback, UDP, ping or exit routing. Iroh cannot be combined
  with other providers or offline work files.
- Each TCP flow gets one QUIC connection and one bidirectional stream.
  Both endpoints select `potty/tcp/1/<port>` as their application protocol.
  The publisher checks the authenticated endpoint ID before connecting
  to its own guest loopback. It sends a one-byte acknowledgment (`0x01`)
  once the guest accepts, then passes bytes in both directions. Each side
  limits active flows to 16. The publisher closes idle flows after a minute.
  Once its service finishes, it waits for the receiver to get every byte
  or for QUIC to report a lost connection.
- All processes in a guest share that guest's access. A grant covers the
  port, including any replacement service on it. Use only trusted apps,
  workloads and peers. Closing the tab ends the guest and its identity.

## Verify

With the same toolchain, install the Playwright browser if needed.

```sh
pnpm exec playwright-core install --only-shell chromium
pnpm bench:iroh
```

Three isolated Chromium contexts exercise two transfers, self-pairing
rejection, an unpaired guest, an unauthorized ID, the wrong port and
shutdown. The test checks the publisher's request count, the received
size and the file digests. A second relay behind a 100 KiB/s link then
serves eight downloads at once, and all of them must arrive complete. The
test uses only local infrastructure. It does not measure cross-device
latency or test a public relay.
