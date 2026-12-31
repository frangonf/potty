# Share one review API over Iroh

This private browser SDK shares one live HTTP service. Only the publisher
runs the service. Changes made over an interactive link affect its data.
The receiver gets no terminal, controller, filesystem or raw network handle.
To serve the compiled frontend too, use `environment.application(name)`
as the selected service. The [workspace](../apps/review/README.md)
uses this option.
To work independently, open a fresh copy of the immutable review artifact.

## Setup

Prepare the [Iroh assets](../examples/iroh/README.md#use-the-session-sdk)
from the same build. Install `iroh.js` and `iroh_bg.wasm` under a trusted
same-origin asset directory. Use a configured HTTPS relay with a matching
WSS endpoint. The trusted page must allow those exact destinations and WASM.
Keep these permissions off the application origin. The local test permits
an HTTP relay on 127.0.0.1 for loopback pages.

The relay handles every connection. It can observe endpoint identifiers,
timing and traffic volume. Exchange **full endpoint IDs** through an
authenticated channel and verify them on both devices. A display name
alone cannot authorize a reviewer.

## Publish from a trusted host

```ts
import { openServicePeer } from '@potty/session/peer'

const publisher = await openServicePeer({
  assets: '/potty/',
  relay: trustedRelayOrigin,
  expiresAt: Date.now() + 600_000,
  signal: serviceLifetime.signal,
  role: 'publish',
  access: 'observe',
  serve: (request) => selectedService.fetch(request),
})
// Show publisher.id. Confirm the selected service, expiry and reviewer.
await publisher.pair(verifiedReceiverId)
```

Choose `observe` for GET and HEAD only. Some applications reveal private
data or change state on GET. The method check cannot establish safe
observation for such an application. Use a separate reviewed API for
strictly read-only access. Choose `interactive` only after explicitly
authorizing POST, PUT, PATCH and DELETE. All paths on that service are
available. Avoid sharing a proxy, administrative API or private service.

Keep the selected endpoint fixed. Abort the grant before service restart,
reset, dismissal, logout, replacement or disposal. The supplied handler
must respect `request.signal`. Once a write has reached the application,
cancellation cannot undo it. Inspect the result before retrying.

## Receive on another trusted host

```ts
import { openServicePeer } from '@potty/session/peer'

const receiver = await openServicePeer({
  assets: '/potty/',
  relay: trustedRelayOrigin,
  expiresAt: Date.now() + 600_000,
  role: 'receive',
  access: 'observe',
})
// Show receiver.id and verify the corresponding display on the publisher.
await receiver.pair(verifiedPublisherId)
// Show receiver.access. Bind the display to receiver.signal.
const response = await receiver.fetch!(
  new Request('http://localhost/api/notes'),
)
const notes = await response.json()
await receiver.close()
```

Use the synthetic URL origin `http://localhost`. No local host socket is
opened. Bind the fetch callback to one isolated preview with explicit
consent. Treat the response as untrusted. Never inject remote HTML into
the host. Only the method, path, query, content type, status and payload
are transported. Cookies, bearer headers, redirects and upgrades are
unsupported. The receiver cannot select a destination.

Specifying `access` on the receiver enables a live monitor. The receiver
offers no requests until `pair()` verifies a response from the paired
endpoint. If either person selects `observe`, the receiver blocks writes
before transmission with status 403. The publisher independently checks
every HTTP method. The app cannot change this policy. The receiver needs
a fresh ID and approval to raise its limit.

One separate control stream carries the access level, then exchanges a
one-byte pulse no more often than every five seconds. It never calls the
application handler or takes an HTTP slot. Disconnection, expiry or loss
of the monitor aborts `signal` and closes the grant on detection. Cleanup
finishes asynchronously via `closed`. A stalled connection can take up to
the idle timeout to detect. Application code and browser storage can
retain data they already received.

Both sides need the monitor-capable SDK. The original receiver contract
without `access` still works with a per-request publisher policy.
Such a receiver can discover revocation on its next call. The native
GET example uses the original protocol.

Each endpoint accepts one pairing and expires within an hour. Closing
either side ends its sessions over this link. Keep control of the guest
and unrelated peers with their respective owners. Call
`await publisher.close()` to revoke the grant and retire that identity.
`closed` also settles on expiry or abort. A failed transfer does not
automatically reconnect. A suspended tab can delay timeout detection.

The relay transport authenticates the selected endpoint and protocol.
A length-prefixed request carries up to 8 KiB of metadata and 8 MiB of
upload data. Four calls can run at once. The receiver queues up to 256
more in order. Each response read grants one
frame of up to 64 KiB. A silent request times out after one minute.

## Native peer

The [optional Rust example](review-native-peer.md) pairs with the same
browser publisher over a separate, local two-peer relay. It can read a
single GET path. The browser remains the only owner of the Linux guest.

## Local verification

In the [pinned development shell](development.md#optional-tools), run

```sh
export PATH="$(nix-build --no-out-link nix/iroh.nix)/bin:$PATH"
pnpm build:iroh --lab
node --test testbench/review-peer.test.ts
node testbench/review-peer-smoke.ts
```

The smoke test uses independent Chromium contexts, synthetic HTTP services
and a real loopback relay. It checks wrong IDs, denied writes, binary
transfers, monitored pairings, revocation from both sides and interruption
of a live response. It supplies no evidence
about external relays, independent devices, direct P2P or production
network policy. Review the [Iroh redistribution requirements](../THIRD_PARTY.md#optional-rust-examples)
before hosting the prototype.
