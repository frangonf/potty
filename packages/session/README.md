# @potty/session

Private ESM session client. Supply a provider with list and open methods.
The built-in project client uses the Potty gateway on the current origin.
Keep its private token in memory.

```js
import { sessions, projectClient } from '@potty/session'

const workspace = sessions(projectClient(token))
const id = await workspace.start()
const viewer = await workspace.watch(id, onEvent)
const controller = await workspace.attach(id, onEvent)
controller.send({ type: 'input', text: 'pwd\r' })
await controller.detach()
await viewer.detach()
await workspace.dispose()
```

Use `create(onEvent)` to start already attached. The stable session ID
is distinct from each temporary channel ID. Commands to rename or end a
session require control. A host workspace releases its connections when
disposed. A guest workspace can also own and stop its execution environment.

## Browser Linux

Copy the contents of `node_modules/@potty/session/dist/guest/` into your
same-origin static directory at `/potty/`. Serve .mjs as JavaScript and
.wasm as application/wasm. Use a JSPI-capable browser. The guest worker
loads its own assets, so host-only apps can omit this directory.

```js
import { createGuest } from '@potty/session/guest'
const workspace = await createGuest({ assets: '/potty/' })
const id = await workspace.start({ name: 'Sandbox' })
```

By default the base image has a shell, 384 MiB of guest memory and no network.
A reload ends the guest and discards files. Separate sessions share the guest
filesystem. Run only trusted workloads. A browser tab does not expose a host
shell. Disposing this workspace terminates the worker and its guest.

For a coding tool, serve a trusted Unkernel-compatible aarch64 image with the
tool installed, using HTTP range requests. Configure your own Wisp endpoint
and an explicit list of allowed TLS destination names on port 443.

```js
const workspace = await createGuest({
  assets: '/potty/',
  distro: '/images/dev.erofs',
  memoryMiB: 1536,
  proxy: { url: 'wss://proxy.example.org/wisp/', hosts: ['api.example.org'] },
})
const id = await workspace.start({
  name: 'Review',
  argv: ['/usr/local/bin/your-agent', 'review'],
})
```

Use HTTPS or localhost. Set proxy policy and authentication on your server
too. The proxy sees destinations. Do not put credentials in the asset URL,
argv, client bundle or logs. Configure the actual API destinations for your
tool, including any needed for authentication. Embedded images, third-party
agents, API accounts and hosted proxies are outside this private package.
See [Unkernel](https://github.com/pithings/unkernel) for guest image and Wisp
requirements. Retain all notices and review kernel source obligations before
redistributing any build.
