# Connect one application service to a review

Private prototype. Keep ordinary reviews offline. Pair only in a trusted
Potty host and use a disposable backend with synthetic data. Never paste
a pairing code into a preview, a terminal running PR code, a URL or a PR.
Anyone controlling scripts on the trusted host can use its grants.

## Local frontend and browser backend

Run the foreground helper on the same machine as the browser. Substitute
the exact trusted Potty origin. For a local experiment use two distinct
loopback origins and a free unprivileged port.

```sh
potty connect --origin http://127.0.0.1:5180 --port 8000 \
  --client-origin http://127.0.0.1:5173 --ttl 600
```

The helper listens on IPv4 loopback. Keep the two secrets separate.

1. Copy the line beginning with `potty1.` into the trusted Potty host.
   Check the frontend origin, port and expiry. Select one guest HTTP
   service and approve the connection. The permission includes writes.
2. Give the separate `X-Potty-Key` value to the trusted local development
   server only. For example, in Bash, read it into the foreground
   process environment without putting the value in shell history.

   ```bash
   read -rs POTTY_KEY
   POTTY_KEY="$POTTY_KEY" pnpm dev
   unset POTTY_KEY
   ```

3. Stop the helper with Ctrl+C, revoke in Potty or close the owning page.
   Pair again for a new grant. The helper never retries a request.

### Use an existing Vite frontend

Install the private packed `@potty/network` package in a trusted frontend
project. Add the plugin to the project's Vite configuration. This example
uses the helper command above. It leaves the original browser calls such
as `fetch('/api/notes')` unchanged. List only the methods the frontend
needs. Remove the POST entry for a client that only reads.

```ts
import { defineConfig } from 'vite'
import { viteReviewProxy } from '@potty/network/dev-proxy'

export default defineConfig(({ command, isPreview }) => {
  const key = process.env.POTTY_KEY
  if (command !== 'serve' || isPreview || !key) return {}
  return {
    plugins: [
      viteReviewProxy({
        origin: 'http://127.0.0.1:5173',
        port: 8000,
        key,
        sameOriginRoutes: [
          { method: 'GET', path: '/api/notes' },
          { method: 'POST', path: '/api/notes' },
        ],
      }),
    ],
  }
})
```

Open `http://127.0.0.1:5173` exactly. The plugin binds Vite to that
address and port, disables CORS and refuses a different listener. It
requires a standalone HTTP development server without another Vite proxy,
TLS, middleware mode or a wildcard host policy. The plugin runs only
when the key is present in this example. Keep the key out of `VITE_*`
variables, public environment prefixes, client defines, project files and
other plugins.

The optional `sameOriginRoutes` list permits up to 32 exact pairs of
method and path below `/api/`. Use GET, HEAD, POST, PUT, PATCH or DELETE.
Queries, trailing slashes, escapes, wildcards and path normalization are
excluded. Unmarked calls require same-origin Fetch Metadata, mode
`cors` or `same-origin`, and destination `empty`. Writes must also supply
the exact Origin. These checks exclude ordinary navigations, scripts and
requests from other sites. Local processes can forge browser headers.

The list controls which requests can omit the marker. It does **not**
limit the underlying guest service grant. Code on the trusted frontend
can still use the marked API below. The helper's secret stays in the
development process. Configure native EventSource separately with
`eventSourcePaths`.

### Marked requests and other development servers

For explicit request markers or a custom server, mount the Node middleware
before static files, CORS or any other proxy. The low-level middleware
uses the same options. Here is the equivalent manual Vite setup without
any exceptions to the marker requirement.

```ts
import { defineConfig } from 'vite'
import { createDevProxy } from '@potty/network/dev-proxy'

export default defineConfig({
  server: { host: '127.0.0.1', port: 5173, strictPort: true, cors: false },
  plugins: [
    {
      name: 'local-review-backend',
      configureServer(server) {
        server.middlewares.use(
          createDevProxy({
            origin: 'http://127.0.0.1:5173',
            port: 8000,
            key: process.env.POTTY_KEY ?? '',
          }),
        )
      },
    },
  ],
})
```

Call the same-origin API from the frontend. The header below is a required
request marker. It grants no access to the helper.

```js
const response = await fetch('/api/notes', {
  headers: { 'X-Potty-Proxy': '1' },
})
if (!response.ok) throw Error('Review backend unavailable')
const notes = await response.json()
```

The middleware forwards only `/api` and its children. It requires the
expected Host, a loopback client and a same-origin request. It sends its
own Origin and secret to the helper. It never forwards cookies or bearer
credentials. It blocks active responses with a sandbox, restrictive MIME
types and nosniff. Treat response data as untrusted. Do not inject it as
HTML. Stop the local development server when finished.

### Incremental responses and server-sent events

The proxy sends HTTP headers as soon as the guest responds. Read the body
incrementally for an open stream. For example, this client takes one
newline-delimited message before cancelling the request.

```js
const response = await fetch('/api/ticks', {
  headers: { 'X-Potty-Proxy': '1' },
})
if (!response.ok || !response.body) throw Error('Stream unavailable')
const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
try {
  let line = ''
  while (!line.includes('\n')) {
    const { done, value } = await reader.read()
    if (done) break
    line += value
    if (line.length > 65536) throw Error('Line too long')
  }
  output.textContent = line.split('\n')[0]
} finally {
  await reader.cancel()
}
```

Browser `EventSource` cannot set the request marker. To enable it, add
an explicit list of GET endpoints in the trusted local Vite configuration.
The default list is empty.

```ts
createDevProxy({
  origin: 'http://127.0.0.1:5173',
  port: 8000,
  key: process.env.POTTY_KEY ?? '',
  eventSourcePaths: ['/api/events'],
})
```

For these paths the middleware accepts an unmarked request only with
`Accept: text/event-stream` and same-origin Fetch Metadata (`same-origin`,
`cors`, `empty` for Site, Mode and Dest). It rejects a conflicting Origin or
Host. The list allows up to 32 exact paths below `/api/`, without wildcards
or query strings. The development server still authenticates to the
loopback helper with the secret. Fetch Metadata protects against other
websites in a conforming browser. A local process can forge these headers.
Use only a trusted workstation and a trusted frontend origin.

```js
const source = new EventSource('/api/events')
source.onmessage = ({ data }) => {
  output.textContent = data
}
window.addEventListener('pagehide', () => source.close(), { once: true })
```

Call `source.close()` on component unmount as well. EventSource can
automatically reconnect using GET. Only use endpoints safe to repeat.
Both directions of the bridge preserve the SSE Accept value and an
optional `Last-Event-ID` of up to 256 printable ASCII bytes. Treat these
IDs as untrusted application data. Never put secrets in them. Older
`potty1` peers still exchange ordinary HTTP, but may omit event headers.
Use matching CLI and SDK versions when resume is required. If the browser
lacks Fetch Metadata, use a marked fetch and parse its response stream.

### One optional writable WebSocket

Only `connect` supports an additional application WebSocket. Use it for
a trusted local frontend that needs one fixed API such as a live editor.
Leave it disabled for read-only observation. Both peers can send application
messages, including commands that modify the backend.

```sh
potty connect --origin http://127.0.0.1:5180 --port 8000 \
  --client-origin http://127.0.0.1:5173 --ws-path /api/live --ttl 600
```

1. Paste the resulting `potty2.` invitation into the trusted Potty host.
   Check the exact frontend origin, service, socket path and expiry. Approve
   **Allow WebSocket writes** separately. Choose a compiled API service
   without a replacement provider. Older hosts cannot accept this code.
2. Add `wsPath: '/api/live'` to the `viteReviewProxy` options above.
   Keep the same private development key. No HTTP marker exception is
   needed for the socket. The frontend can use ordinary browser code.

```js
const socket = new WebSocket('/api/live')
socket.onmessage = ({ data }) => {
  if (typeof data === 'string') output.textContent = data
}
window.addEventListener('pagehide', () => socket.close(), { once: true })
```

The trusted Vite process checks the exact Host, Origin and path, then
authenticates to the local helper with its private header. Vite retains
its HMR channel outside `/api`. The helper terminates the application
WebSocket locally. Only bounded messages traverse the existing paired
control connection. The guest sees its own loopback Host and Origin.
No browser cookies, request headers, URL credentials, subprotocols,
compression, close reasons, private networks or raw TCP are forwarded.
Neither `share` nor the gateway supports this option.

Use one exact path below `/api/` up to 256 ASCII characters. Each segment
must start with a letter, digit, underscore or hyphen. It can also contain
dots after that first character. Queries, escapes, empty segments and
wildcards are refused. Only one socket can be open at a time. Text and
binary messages are limited to 64 KiB each. Each direction requires an
acknowledgement before forwarding another message. The helper pauses
frontend reads and allows up to eight already parsed messages totaling
at most 64 KiB in reserve. Overflow, malformed frames, stalled delivery
or an idle minute close the socket. The handshake and acknowledgements
have a 15-second deadline. There is no automatic replay or reconnection.
Explicit revocation, guest reset and lease expiry also end the HTTP grant.

## Preview frontend and local backend

```sh
potty share --origin http://127.0.0.1:5180 --port 8000 --ttl 600
```

This authorizes HTTP GET and HEAD on all paths of `127.0.0.1:8000`.
Add `--allow-writes` only when the preview should be allowed to send POST,
PUT, PATCH and DELETE. GET can also disclose private data or have side
effects. The grant targets a port, including any replacement listener.
Stop the helper before changing the backend. No arbitrary host, DNS,
redirect, shell, cookie session, WebSocket upgrade or TCP tunnel is available.

Review the pairing details on the trusted host. Route only the intended
service's preview requests to the returned fetch function. Keep it separate
from the guest's own network. Never pass the helper address, grant or code
to the remote application's JavaScript.

The isolated app can open an EventSource on a path routed to the shared
service. It uses the preview origin and needs no frontend proxy. The
environment's service grant imposes a one-minute per-request deadline,
even on an active response. Plan for explicit cancellation and reconnect
behavior when using long-lived feeds. A fresh request still needs a live grant.

## Browser SDK

The trusted host must allow `http://127.0.0.1:*` in its own `connect-src`
for this optional integration. Keep the untrusted app's policy unchanged.
Browser settings may require local network permission. No credentials
belong in assets. A host should read the code once from a private input,
clear it and avoid logging events containing the code.

```ts
import { inspectPairing, pairService } from '@potty/network/connect'

const details = inspectPairing(code)
// Show details and await an explicit decision about the selected service.
const link = await pairService(code, {
  signal: serviceLifetime.signal,
  serve: details.mode === 'connect' ? selectedService.fetch : undefined,
})
if (link.fetch) {
  const result = await link.fetch(new Request('http://localhost/health'))
  await result.body?.cancel()
}
link.close()
await link.closed
```

For an invitation carrying `details.wsPath`, obtain an additional decision
for that exact path. Bind the WebSocket and HTTP callbacks to the same
direct service. The host owns the lifetime signal and aborts it on loss
of authorization. The SDK rejects a mismatched or missing socket grant.

```ts
const path = details.wsPath
if (
  details.mode !== 'connect' ||
  !path ||
  approvedWritablePath !== path ||
  service === env.manifest.development ||
  !env.services().includes(service)
)
  throw Error('Choose and approve one compiled guest API')

const link = await pairService(code, {
  signal: AbortSignal.any([env.signal, serviceLifetime.signal]),
  serve: (request) => env.fetchGuest(request, service),
  webSocket: {
    path,
    open: (channel, signal) =>
      env.webSocket(path, [], channel, { service, signal }),
  },
})
```

Use a fresh AbortController per grant. Abort it on reset, replacement,
restart, logout, withdrawal or disposal. Abortion interrupts active calls.
The default CLI lifetime is 15 minutes. A grant lasts at most one hour.
The helper checks the exact Host and Origin plus one-time invitation.
The browser checks the helper's private proof and approved metadata before
dispatch. The control response remains open while the grant is live.
Loss of that connection ends the grant. Detection can take time after a
crash. `closed` confirms local revocation. A delivered write may already
have taken effect. Inspect the result before attempting another write.

For HTTP only the path, query, method, content type, SSE negotiation fields
and body cross into the selected service. Responses carry the status, content type
and a streamed body.
The helper allows four active requests with at most 8 MiB per upload.
Further requests wait in order for up to one minute. Open streams keep
their slots, so four of them leave none for other requests.
Each guest response sends one chunk of up to 64 KiB at a time and waits
for the helper's write acknowledgement before continuing. The proxy uses
Node stream backpressure. In reverse, the SDK pulls the next block on
demand and delivers up to 64 KiB per read. Browser and socket buffers are
separate. An unread response holds its request slot until EOF, cancellation,
revocation or timeout. Consume or cancel every body. The helper drops idle
sockets after one minute. The browser allows one minute to upload and
receive local headers, then one minute between reads. Shorter deadlines
from the environment still apply. There is no private DNS, general egress
or credential forwarding.

## An approved NetBird service

A trusted host can borrow a connected `@potty/netbird` client for one API.
Complete interactive login separately. Neither the guest nor its preview
receives the client, peer credentials, network routes or a general dialer.
Use a dedicated peer and an organizational policy that permits only the
reviewed service.

```ts
import { pairPrivateService } from '@potty/network/private-service'

const service = pairPrivateService({
  client: authorizedNetbirdClient,
  host: approvedPrivateIPv4,
  port: 8000,
  expiresAt: Date.now() + 300_000,
  signal: serviceLifetime.signal,
})
const result = await service.fetch(new Request('http://localhost/health'))
await result.body?.cancel()
service.close()
await service.closed
```

Use an exact private address from trusted policy. Each request checks
management and synchronization status. A reported loss revokes the grant.
Status updates are sampled. Explicit revocation aborts pending requests
immediately. Closing the grant leaves the borrowed client with its owner.
Only HTTP over the selected overlay socket is available. The service
receives the chosen private host and port. The adapter rejects redirects,
public IPs, loopback and DNS. It has a one-minute request deadline,
the same upload and concurrency limits, and the same method restrictions
as `potty share`. Enable `allowWrites: true` only after a separate review.
Test the actual mesh policy, revocation and cleanup on an approved network
before relying on this experimental integration.

## Synthetic checks

Use the [development toolchain](development.md#toolchain).

```sh
node --test testbench/connect.test.ts testbench/connect-private.test.ts testbench/connect-proxy.test.ts testbench/connect-ws.test.ts
pnpm build:sdk
node testbench/connect-browser.ts
```

The first tests use loopback listeners and a simulated NetBird peer.
The Chromium check packs the SDK, type-checks an independent consumer and
exercises both directions, denied origins, the Node development proxy and
revocation with a synthetic HTTP handler. No check enrolls a peer or
contacts a private network.

### Local Vite and browser Linux

On Linux x64, run `pnpm bench:review-connect` to prepare a temporary
native installation from the locked fixture and test both directions
through a real guest. The wrapper removes its disposable installation
on exit. To reuse an existing installation, set `POTTY_NATIVE_VITE` to
the absolute path of the fixture's `node_modules/vite` directory.

The optional integration check requires the trusted Node image and a local
Vite installation from the [development fixture lockfile](../examples/review-vite/runtime/).
On Linux x64, prepare a separate native copy with the pinned tools. The
architecture change applies only to the disposable copy.

```sh
export POTTY_BRANCH_BASE="$(nix-build --no-out-link nix/branch.nix)"
fixture="$(mktemp -d)"
cp examples/review-vite/runtime/package.json examples/review-vite/runtime/pnpm-lock.yaml "$fixture/"
sed 's/- arm64/- x64/' examples/review-vite/runtime/pnpm-workspace.yaml > "$fixture/pnpm-workspace.yaml"
pnpm --dir "$fixture" install --frozen-lockfile --ignore-scripts --prod
POTTY_NATIVE_VITE="$fixture/node_modules/vite" node testbench/connect-vite.ts
POTTY_NATIVE_VITE="$fixture/node_modules/vite" node testbench/connect-ws-browser.ts
```

The test starts a trusted Vite server on loopback with an empty project
and no user configuration. Ordinary GET and POST calls read and change
synthetic SQLite notes through the guest. The test checks a denied query,
cross-origin denial, marked fallback and credential filtering. It resumes
a guest event feed using its last event ID, closes it and waits for
cancellation. It checks the served JavaScript for both secrets and verifies
that a guest reset revokes the connection. In reverse it opens an isolated
React preview against a temporary local backend, reads an SSE event,
closes the stream and confirms a write is refused before reaching that
backend. The separate WebSocket test uses the emitted helper, a Vite
frontend and an isolated browser Linux echo service. It checks text,
binary, concurrent HTTP, credential filtering, a foreign browser origin,
query refusal and reset. Pass `--workspace` to the WebSocket test to
repeat through the review site's file picker and approval dialog. Changing
services or going back clears the checkbox. Opening the socket counts
once, regardless of the number of messages. Revoking the grant closes the
socket. Remove the temporary dependency directory when finished.
