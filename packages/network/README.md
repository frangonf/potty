# @potty/network

Private ESM package for explicit service connections. Keep the network
option absent for an offline shell.

## Review connections

Use [`@potty/network/connect`](../../docs/review-connect.md#browser-sdk)
for a paired local process and [`@potty/network/dev-proxy`](../../docs/review-connect.md#use-an-existing-vite-frontend)
for an existing development server. For an operator-managed service,
see [the review gateway](../../docs/review-gateway.md). Each connection
requires an explicit grant. The [review SDK](../../docs/review-sdk.md)
can also operate offline.

## Model requests

For one model operation in browser Linux, choose one route per guest.

### Server

On a trusted Node host, mount the handler on the same origin as the
application. Use a canonical HTTPS origin or a loopback address. Create
one gateway per authenticated session and revoke it on logout. Use a
server-side secret store for the provider key.

```js
import {
  createGateway,
  openaiResponses,
  codexArgs,
} from '@potty/network/server'

const gateway = createGateway({
  origin: 'https://work.example',
  upstream: openaiResponses({ model, apiKey }),
  maxRequests: 32,
})

// In your HTTP server, before any body parser, for this authenticated session:
if (req.url === gateway.network.endpoint) {
  await gateway.handle(req, res)
}
```

Keep `gateway.network.token` private. Deliver it only to the authorized
browser over a protected channel. Keep it out of URLs, logs, static files
and persistent browser storage. The demo uses manual pairing. The caller
must route requests to the right gateway in multi-user applications.
The handler verifies the exact Origin, Host and bearer token and rejects
redirects from the built-in provider. Preserve these headers at your
trusted reverse proxy. Use TLS outside loopback and disable response
buffering. Each gateway expires after 30 minutes by default. Call
`gateway.close()` to abort active requests and reject subsequent ones.
`gateway.stats()` returns counters without messages or credentials.

The built-in provider uses the OpenAI Responses API with stream enabled,
storage disabled and a fixed model, accepts local text tools and caps
output at 4096 tokens per request. Set your own provider budget. Use
`codexArgs(model)` on the server to supply non-secret CLI arguments for
the configured model.

### Browser

```js
import { gateway } from '@potty/network'
import { createGuest } from '@potty/session/guest'

const workspace = await createGuest({
  assets: '/potty/',
  distro: '/images/development.erofs',
  network: gateway({ token }),
})
```

All processes sharing this guest can spend the same request budget and
send guest data. Separate guests and gateway tokens across trust domains.
The application and worker must be trusted. The guest sees a loopback
endpoint at `http://127.0.0.1:8123/v1/responses`. The image needs BusyBox nc
with persistent listen and exec support, and kwbox vsock. The guest sends
HTTP/1.1 POST with Content-Length. The worker forwards just the body and
creates its own headers. It accepts a maximum 4 MiB request, 32 MiB reply
and four concurrent calls. Wisp and this route are mutually exclusive.

For a cooperating service use `direct({ endpoint })` from `@potty/network`
with a complete HTTPS URL. The browser uses its own connection and the
service must support CORS for JSON POST. This mode sends no cookies or
authentication. The endpoint must enforce its own policy. Never use a
credential in the URL or put a provider secret in a browser build.
