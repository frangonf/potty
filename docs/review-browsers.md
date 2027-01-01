# Review browser checks

The offline Field notes preview ran in the following headless Linux x64
builds. Each engine ran the review app and a separate consumer of a freshly
packed `@potty/session` with its own code, declarations and static assets.

| Engine                                  | Review app | Packed consumer | Application writes      |
| --------------------------------------- | ---------- | --------------- | ----------------------- |
| Chromium 160.0.8195.19 and 161.0.8219.4 | Pass       | Pass            | Native request stream   |
| Firefox 159.0                           | Pass       | Pass            | Bounded explicit upload |
| WPE WebKit 27.2                         | Pass       | Pass            | Native request stream   |

The cases cover a cold Node guest, a real shell command, a binary echo,
a SQLite note saved from the embedded app, refresh without losing the note,
reset to seed data on a fresh display origin and Stop. The checks revisit
both display origins in the original storage partition to check that no
registrations or controlling service workers remain. A second trusted window
with an independently bundled SDK sends a write to its opener's environment.

This matrix covers this synthetic offline project on these builds. WPE
results do not establish Safari or iOS compatibility. Mobile hardware,
browser extensions, private modes, external networking and peer connections
need separate tests.

## Reproduce

From a [prepared development shell](development.md), run
`pnpm bench:review-browsers` on Linux. It uses the headless shell from
`pnpm exec playwright-core install --only-shell chromium`. To override it,
set `CHROME` to an absolute path to a compatible test Chromium. Use
the locked Node and Vite guests and the Firefox and WebKit toolchain. The
latter includes a matching Playwright driver and Mesa software renderer.
Install dependencies before disconnecting. The checks themselves only
need local files and synthetic loopback traffic.

```sh
export POTTY_BRANCH_BASE="$(nix-build --no-out-link nix/branch.nix)"
export POTTY_BROWSER_TOOLS="$(nix-build --no-out-link nix/review-browsers.nix)"
pnpm build:sdk
node --test testbench/review-browsers.test.ts
node testbench/review-browsers.ts
```

Append one or more engine names to select a subset, for example
`node testbench/review-browsers.ts firefox`. Run with writable temporary
space for a fresh demo and SDK consumer. No shared review output is required.
The runner creates disposable profiles and refuses requests outside its
synthetic sites. It fails on launch or missing capabilities. If you already
have matching Playwright test binaries for the project's installed
`playwright-core`, omit `POTTY_BROWSER_TOOLS` to use them.

## Optional live edits

The `pnpm bench:review-browsers` command also runs a development workload
with the locked Vite image. The direct driver only runs this case when
asked. To check just live edits after the setup above, use

```sh
export POTTY_VITE_BASE="$(nix-build --no-out-link nix/review-vite.nix)"
node testbench/review-browsers.ts --vite
```

The live-edit checks ran in Chromium 160.0.8195.19, Firefox 159.0 and
WPE WebKit 27.2 on Linux x64, each with the app and packed consumer.

In the review app the test selects **Live edits**, opens the application
in a second tab and types this command into the guest terminal.

```sh
sed -i 's/Field notes/From shell/' Card.jsx
```

Both displays must update while retaining different unsent drafts. The
external consumer uses the SDK's file writer followed by a guest shell
edit. The new tab has its own origin, a detached opener and no guest worker
of its own. The test revisits that origin in its top-level storage
partition after closing the tab. Refresh must preserve the code change and
a saved SQLite note. Reset must restore both original values.

The fixture's React root explicitly accepts updates to `Card.jsx`. See
[the Vite example](../examples/review-vite/README.md) for the module
boundary. Other edits may trigger a page reload.

The runner also connects a second WebSocket to the real guest Vite server,
verifies its `vite-hmr` subprotocol and connected message, sends a ping and
checks the clean close. A test-only guest service on port 7210 streams
server-sent events through the same display origin. The guest only sends
the second event when the browser acknowledges the first over HTTP.
After `EventSource.close()` the guest must report zero clients within six
seconds. This checks incremental delivery and cancellation independently
of hot reload.

## Write through the SDK

Use a fresh request for each call. The URL refers to guest loopback.
Keep credentials and host URLs out of this API.

```ts
import { serviceRequest } from '@potty/session/preview'

const result = await environment.fetch(
  serviceRequest('http://localhost/api/notes', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: 'Call Ana' }),
    signal,
  }),
)
if (!result.ok) throw Error('Could not save note')
```

In an application running inside the preview, use ordinary same-origin
`fetch('/api/notes', { method: 'POST', body: JSON.stringify({ text }) })`.
Explicit strings, byte buffers, typed arrays and Blobs up to 8 MiB work
across the tested engines. When using JSON, set its content type explicitly
if the server requires it.

In every browser, an HTML form that navigates with POST receives HTTP 501
and never reaches the guest. Submit the data with same-origin `fetch`.

### Browsers without Request.body

In Firefox 159 a native request exposes no readable body stream. Reading
the whole request first would bypass the upload limit. The embedded
application shim therefore snapshots only a known-size, explicit input.
A private message channel hands it to the controlling display worker.
A short opaque handle is bound to the exact client, method and URL digest.
Only that handle goes in a header and the worker removes it before guest
dispatch. The normal display authorization checks still apply.

Each display worker holds at most 16 pending offers, four per client and
32 MiB total. They expire after five seconds, are consumed once and are
discarded on cancellation or teardown. No body is inferred from headers.
The same size cap applies to a direct SDK write. A request created by
`serviceRequest` carries a readable stream across separately bundled SDK
copies and trusted same-origin windows. The dedicated guest worker also
adapts the pinned Unkernel request constructor for guest loopback only.

On these browsers the fallback rejects writes made with opaque Request
objects, FormData, URLSearchParams, streams and no-cors mode. XHR writes
receive HTTP 501. Automatic redirects on writes are disabled.
Pass the body explicitly to `fetch(url, init)` or create a fresh SDK
`serviceRequest` instead of cloning or wrapping it. Browsers exposing a
native request stream keep their standard fetch and XHR behavior.
