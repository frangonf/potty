# Proposal for an Unkernel NetBird example

Private draft for review in Potty. No upstream submission has been made.

## Goal

Demonstrate a static web page that runs Linux and reaches permitted
NetBird services without a Potty server. The first example would use
the existing NetBackend interface and an optional browser dependency.
A user can start an offline VM without downloading the peer.

## Minimal integration

Run this in a dedicated module worker on a trusted HTTPS origin. Serve
the matched WASM and loader assets from the application. Supply a
short-lived setup key from a trusted host interaction and discard it
after enrollment.

```js
import { createKernel } from 'unkernel/web'
import { createNetbird } from '@potty/netbird'
import { netbirdBackend } from '@potty/unkernel-netbird'

export async function withNetwork({ assets, setupKey, signal }, run) {
  const peer = createNetbird({ assets, setupKey, signal })
  const net = netbirdBackend(peer)
  try {
    await peer.connect()
    const vm = await createKernel({ worker: false, net })
    try {
      return await run(vm)
    } finally {
      await vm.stop()
    }
  } finally {
    await net.close()
    await peer.close()
  }
}
```

Include the user's management origin for self-hosted deployments.
The identity and status belong to the browser peer. The guest sees its
normal virtual Ethernet address. Keep exits and inbound TCP disabled in
the first example. Describe the browser, memory, authorization and relay
requirements next to the example.

## Review questions

- Would a third-party networking example fit the Unkernel docs, or should
  the integration stay in an external examples index?
- What compatibility tests should an external NetBackend adapter run for
  half-close, backpressure, UDP, DNS and cancellation?
- If a provider later exposes a packet transport, which NetTunnel lifecycle
  and guest-address tests should the provider reuse?

## Acceptance

Test an isolated two-peer overlay, a denied connection and clean teardown.
Confirm that errors never fall back to host networking. Record the pinned
dependency versions, verify the example against packed artifacts, and
clear redistribution and license review before proposing public package
names. Potty's packages remain private.
