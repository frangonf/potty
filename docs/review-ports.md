# Inspect a server started in the guest shell

A review can include up to eight [declared services](review-artifact.md).
Use **Ports** to inspect their current listeners, show a selected endpoint,
restart a service or follow its log. **Check ports** refreshes a passive
view of the guest's IPv4 socket table. The status shows whether the
port was listening at the last check. A listener can still return an
error or speak a different protocol.

## Temporary HTTP view

In Field notes, enter this command in the Node guest terminal.

```sh
node -e 'require("node:http").createServer((req,res)=>res.end("My dashboard")).listen(7777,"127.0.0.1")'
```

Open **Ports**, then **Inspect :7777**. Read the permission and approve
it to open a temporary isolated display. Try opening the same view in
a new tab. Use **Revoke :7777** to close both displays. The terminal
server is still yours. Stop it with Ctrl+C, then check the list again.

The inventory reads `/proc/net/tcp` inside Linux without contacting a
server. A guest can misreport its contents. Only TCP listeners on guest
IPv4 loopback or the wildcard address and ports 1024–65535 qualify.
Over 128 distinct ports or a socket table larger than 128 KiB is an
error. A new check runs before a temporary view opens. Discovery alone
grants no access. There is no host port scan, browser loopback request,
Internet connection or native helper.

## Embedding

```ts
import { mountPreview } from '@potty/session/preview'

const ports = await env.listPorts()
// Let the user select and authorize one unmanaged guest port.
const temporary = await env.openPort(approvedPort, {
  expiresAt: Math.min(Date.now() + 120_000, reviewExpiry),
  signal: owner.signal,
})
const display = mountPreview(container, {
  environment: temporary,
  origin: freshDisplayOrigin,
})
try {
  await display.ready
  await display.closed
} finally {
  temporary.close()
}
```

An `Environment` can own up to four additional views on distinct ports.
Each one permits HTTP GET and HEAD on all paths of one guest port,
including any replacement process that takes over that port. A GET can
have side effects. Keep credentials and sensitive data out of the guest.
The SDK and worker enforce the five-minute maximum and check the clock
again before dispatch. Expiry, explicit closure, owner cancellation,
service restart, reset and disposal revoke the view. A request already
processed by the application may have had an effect.

A temporary view has its own request channel and lifetime. It never joins
the application's service routes, a connection grant, peer sharing or
a fork. Changing the selected service in Potty closes the temporary view.
Declare a service in the manifest for other HTTP methods, WebSockets,
hot reload or sharing. [Terminal links](review-terminal-links.md)
continue to accept declared services only.

## Verification

With the [toolchain](development.md) and a pinned Node image, run

```sh
export POTTY_BRANCH_BASE="$(nix-build --no-out-link nix/branch.nix)"
pnpm build:review --demo
POTTY_REVIEW_VM_TEST=1 node --test testbench/review-ports.test.ts testbench/environment.test.ts
node testbench/review-smoke.ts --basic --ports
```

The browser check starts a guest HTTP server through the real terminal,
opens both displays, checks that a POST fails, revokes the grant, stops
the server, then verifies that its port disappears.
