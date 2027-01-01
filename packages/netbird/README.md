# @potty/netbird

Use TCP and UDP sockets from a browser app on a [NetBird](https://netbird.io/)
network. The browser runs a NetBird peer in a worker and connects to management,
signal and relays over secure WebSockets. A static HTTPS site can serve the
client assets.

Use this package alone for [browser sockets](#standalone-browser-sockets).
Add [`@potty/unkernel-netbird`](../unkernel-netbird/README.md) for a Linux guest.
Both work independently of Potty's terminal and React components.

## Build local package archives

Run `pnpm build:sdk` and `pnpm build:netbird-assets` in the development
environment before packing. From the repository root:

```sh
mkdir -p dist/packages
pnpm --filter @potty/netbird --filter @potty/unkernel-netbird pack --pack-destination "$PWD/dist/packages"
```

Install both local archives together for Unkernel, matching the pinned
`unkernel` peer dependency. For sockets alone install only the NetBird
archive. Keep the WASM, worker and notices together. Run
`CHROME=/path/to/chromium pnpm bench:netbird-packages` to check imports,
TypeScript declarations and the browser fixture outside this monorepo.

## Standalone browser sockets

Build with `pnpm build:netbird-assets` and serve the package's
`dist/` directory on the same HTTPS origin. Give each client a trusted asset
directory and a credential at runtime.

```js
import { createNetbird } from '@potty/netbird'

const peer = createNetbird({ assets: '/vpn/', setupKey })
const off = peer.onStatus(updateConnectionIndicator)
try {
  await peer.connect()
  const socket = await peer.dial({ host: 'server.netbird.cloud', port: 8080 })
  try {
    await socket.write(requestBytes)
    await socket.end()
    for (let bytes; (bytes = await socket.read());) consume(bytes)
  } finally {
    socket.close()
  }
} finally {
  off()
  await peer.close()
}
```

The client owns one module worker. Subscribe for five-second status samples
or call `status()` on demand. A client abort signal ends the client.
An individual dial signal cancels that attempt. Wait for writes and keep
one read active per socket. UDP uses `protocol: 'udp'` and one write per
datagram. A failed operation exposes a stable `NetbirdError.code`.
Calls use the private overlay by default. Exit access requires explicit
configuration. Never run untrusted scripts on the client origin.

See [the Unkernel adapter](../unkernel-netbird/README.md) for standalone guest networking.

## Embed

In the repo's devenv shell, run `pnpm build:sdk` and
`pnpm build:netbird-assets`. Copy the contents of both
`packages/session/dist/guest/` and `dist/netbird-assets/` to the same
trusted, same-origin asset directory. Serve modules as JavaScript and
WASM as `application/wasm`. Use HTTPS or loopback.

```js
import { createGuest } from '@potty/session/guest'

export async function connect(setupKey, managementURL) {
  return createGuest({
    assets: '/potty/',
    netbird: { setupKey, managementURL },
  })
}
```

Pass the returned workspace to the usual session API or React panel.
Use `await workspace.netbirdStatus()` on NetBird guests for the overlay
IP and name, management and signal state, map availability, peer counts
and last ping result. This reads the embedded client’s latest status and reports the latest destination's peer state. It does
not send a new echo request or return the peer inventory or setup key.
Call `workspace.dispose()` to terminate the worker and all its sessions.
Use a fresh one-off [ephemeral setup key](https://docs.netbird.io/manage/peers/register-machines-using-setup-keys)
with a dedicated group and minimal policies. An omitted management URL
selects NetBird Cloud. For self-hosting, pass the trusted HTTPS management
origin explicitly. Keep credentials out of configuration files, URLs, logs,
guest commands and storage. Any script on the page could read the key.
By default each guest has a new in-memory identity. Server-side cleanup depends on the
key's ephemeral setting. A failed startup can still consume a one-off key.

## Interactive login

Pass `deviceLogin: true` instead of a setup key and handle
`onAuth({ url, code, expiresIn })`. For `createGuest`, put the flag inside
`netbird` and use the top-level `onNetbirdAuth` callback. Show the code and
HTTPS verification origin, let the user follow the link, and clear the
prompt when startup finishes or is cancelled. Only approve requests you
initiated on a trusted provider. Cancel via the startup abort signal.
The credential exchange runs in the worker and times out after ten minutes.
The management service must support device authorization. The provider
must allow browser POSTs from the application origin. This is deployment
dependent. No cookie relay or Potty authentication service is involved.

## Remember a peer

Add `identity: { name: 'laptop', passphrase }` alongside a one-off
non-ephemeral setup key. On the next visit supply the same identity and
management URL and omit the setup key. A temporary registration can expire
even with a saved key. If the server has deleted or revoked the peer, remove
the local record with `await forgetIdentity({ name, managementURL })` and
enroll again. Forgetting the local record does not revoke the server peer.
The workspace uses the name `workspace`. Wait for `await peer.close()`
before forgetting the record. Normal shutdown releases the browser lock
after the peer stops. If shutdown fails, the SDK terminates the worker
and waits up to 3.5 seconds for the lock. A second tab cannot forget an
active peer's record. Forced cancellation during enrollment still relies
on browser cleanup.

Use a dedicated trusted origin. The worker stores only an AES-GCM encrypted
WireGuard key, salted PBKDF2-SHA256 (600,000 iterations), and a random IV
in IndexedDB. Origin, server and name scope reuse. Use a unique high-entropy
passphrase. Storage theft permits offline guessing and malicious scripts on
this origin can intercept input. Web Locks prevent simultaneous use of one
record. Storage, lock or decryption failures stop enrollment. A failed
save after registration can still consume a setup key. No shell, filesystem,
setup key or passphrase is restored.

## Optional exit node

For public IPv4, opt in explicitly at enrollment. Supply the numeric address
of a trusted public resolver. The exit must be assigned to this guest in
NetBird. Select a route at runtime or enable Auto Apply. See the [operator guide](../../docs/netbird.md#try-an-internet-exit).

```js
const guest = await createGuest({
  assets: '/potty/',
  netbird: { setupKey, exitNode: { dns: '1.1.1.1' } },
})
const { exitNode } = await guest.netbirdStatus()
```

Selecting an exit in the static workspace also loads the matching Alpine
image for certificate-checked HTTPS. SDK users choose the Linux image
independently. To use the workspace image, copy `potty/alpine.erofs` from
`dist/netbird` alongside your worker and pass
`distro: { url: '/potty/alpine.erofs', sha256: alpine.sha256 }` to
`createGuest` with the [matching digest](../../apps/workspace/src/alpine.ts).
This form reads the entire image into worker memory and verifies it before
enrollment. The string URL form still uses lazy HTTP range requests.
The built-in base image's BusyBox wget cannot validate TLS certificates.

`exitNode` is absent in private mode. In exit mode, `exitNode.ip` is the
selected peer's overlay address or `null` while waiting for the default
route. This describes route availability. Verify actual egress separately.
The client rechecks status on each new public operation.
NetBird enforces its current WireGuard routes on each packet,
including more specific routes. The resolver uses the embedded peer's
UDP and TCP sockets. Only IPv4 answers are used. Public DNS requests
can disclose queried names to the resolver and exit.

### Route controls and split DNS

For exit-enabled clients, read `(await peer.status()).exitNode.available`
and call `await peer.selectExit(id)` or `await peer.selectExit(null)` to
stop public access. Guests expose `workspace.selectNetbirdExit(id)`.
Selection is asynchronous. Wait for `exitNode.active` and `exitNode.ip` to
confirm installation. Switching closes existing public sockets. Private
connections remain independent. `subnets` lists installed IPv4 prefixes on
connected peers. Configure and distribute those routes in NetBird.

Set `privateDNS: [{suffix: 'office.example', dns: '10.44.0.53'}]` in the
enrollment options. Exact peer names take priority, then the longest matching
suffix. Only private IPv4 answers are accepted for these zones. Failures never
retry through public DNS. Configure private suffixes before opting into an
exit. The SDK supports 32 rules, the workspace form supports one. These are
explicit rules, separate from managed NetBird DNS settings.

## Inbound TCP

The default peer blocks inbound traffic. Setting `listenPorts: [8081]`
at client creation allows inbound traffic subject to NetBird policy and
limits this library's TCP listeners to the specified ports. Limit the
server-side policy to the source group and port you intend. Never configure
this peer as a router. Use `const server = await peer.listen(8081)`, then
`const socket = await server.accept()`. Allow one outstanding accept per
listener. Close accepted sockets individually and call `await server.close()`
to stop accepting. See [guest publishing](../unkernel-netbird/README.md#publish-a-guest-service).

## Design and verification

[Unkernel's Tailscale integration](https://github.com/pithings/unkernel#join-a-tailnet)
routes IP packets. Here the [NetBird v0.86.1 Go client](https://github.com/netbirdio/netbird/tree/dbbf6a730b75af45b6b62b0805b5ed6b14f14048/client/embed)
owns WireGuard and the userspace network stack. Potty adapts its sockets
to Unkernel's NetBackend. By default, outbound TCP, UDP and ICMP echo are limited to
RFC 1918 and 100.64.0.0/10, excluding the guest's 10.0.2.0/24.
DNS matches fully qualified names in the peer map. Use private IPs for
routed resources. Access requires existing NetBird policies and routes.
All code in the guest shares the peer's access. No direct internet
fallback or IPv6. Inbound TCP requires explicit configuration. A browser
[relays its encrypted traffic](https://docs.netbird.io/manage/peers/browser-client/architecture).

The build uses Git, the pinned Go toolchain and upstream checksums. The
optional binary is about 58 MiB before compression. Keep the notices and
module inventory. See [third-party software](../../THIRD_PARTY.md) before
distributing a build.

Run `CHROME=/path/to/chromium pnpm bench:netbird` for the synthetic browser
test. It intercepts the real client's first management dial. A separate
test build replaces only peer startup and lookup with two in-memory
wireguard-go network stacks. It exercises Linux DNS, HTTP, UDP and ping,
without enrollment, encryption, live relays or any private network.
The fixture is separate from the deployment assets.

The [relay integration test](../../docs/netbird.md#verify-the-browser-path)
runs two real WASM peers through the upstream signal and relay services
on loopback, including a simulated exit destination and route withdrawal.
Account enrollment, routed LAN access and real internet egress remain operator checks.
