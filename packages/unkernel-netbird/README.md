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
