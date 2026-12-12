# @potty/unkernel-netbird

Use an existing browser NetBird client as Unkernel's IPv4 socket backend.
No terminal, React component, Potty host or guest image is required.

```js
import { createKernel } from 'unkernel/web'
import { createNetbird } from '@potty/netbird'
import { netbirdBackend } from '@potty/unkernel-netbird'

const peer = createNetbird({ assets: '/vpn/', setupKey })
await peer.connect()
const backend = netbirdBackend(peer)
try {
  const vm = await createKernel({ worker: false, net: backend })
  try {
    await run(vm)
  } finally {
    await vm.stop()
  }
} finally {
  await backend.close()
  await peer.close()
}
```

Run the kernel in your own dedicated module worker. The backend has live
callbacks so it cannot be passed through a structured-clone boundary.
Create a separate backend per guest. Only share a client between trusted
guests that may use the same network identity, permissions and connection
budget. By default closing a backend releases its flows. Pass
`{ owned: true }` to close the client too. The guest sees virtual Ethernet.
The client owns the overlay address.

## Publish a guest service

With `listenPorts: [8081]` on a dedicated client, call
`const service = await publishGuest(peer, vm, { port: 8081, guestPort: 3000 })`.
Import `publishGuest` from this package. The guest must support kwtty CONNECT.
Monitor `service.closed` for listener failure. Call `await service.close()`
before stopping the guest or closing the client.

For a Potty guest set `netbird.publish` to an array of up to eight such
mappings. Each listener serves up to 16 simultaneous connections. Establishing
a guest connection has a ten-second timeout. Idle streams expire after a minute.
No host socket or arbitrary destination is accepted. A port can change owners
within the guest, so only run trusted workloads while publishing.
