# Disposable application previews

Each call to `mountPreview` or `openPreviewTab` needs a **fresh origin**
on a separate cookie site. Serve the fixed SDK bootstrap files and
isolation headers there. Never use these origins for the workspace,
authenticated APIs or another review. The SDK controls the displayed
application through an explicit channel. The preview origin receives
no storage credentials or environment handle.

## Install the display site

Use the public Node entry in a trusted build. Pass the same workspace
origin to both functions. The destination directory must be new.

```js
import { copyPreviewAssets, previewHeaders } from '@potty/session/assets'

const settings = { hostOrigin: 'https://work.example.org' }
await copyPreviewAssets('display', settings)
const headers = previewHeaders(settings)
```

Use an exact HTTPS origin from operator settings, including a nondefault
port if needed. Use a lowercase hostname and omit credentials, paths,
trailing slash, query, fragment and the default port. The only HTTP
workspace exceptions for local tests are `localhost` and `127.0.0.1`.
For example, use `http://127.0.0.1:8000` for the workspace and a fresh
`http://<uuid>.localhost:8000` for each display.

Serve this directory at the root of each disposable origin. Configure
wildcard DNS and TLS on a separate cookie site, such as
`https://<uuid>.apps.example.net`. Validate the requested hostname.
Return the generated `headers` as HTTP response headers for every
display file. Add `Cache-Control: no-cache` to revalidate on each visit
and set the content type per route.

| Request path        | Installed file under `display/` | Content-Type               |
| ------------------- | ------------------------------- | -------------------------- |
| `/__potty/`         | `__potty/index.html`            | `text/html; charset=utf-8` |
| `/__potty/shell.js` | `__potty/shell.js`              | `text/javascript`          |
| `/__potty/entry.js` | `__potty/entry.js`              | `text/javascript`          |
| `/__potty/ws.js`    | `__potty/ws.js`                 | `text/javascript`          |
| `/potty-sw.js`      | `potty-sw.js`                   | `text/javascript`          |

Serve `/__potty/` directly. Redirecting it to the HTML filename breaks
the worker's shell identity check. Permit only static GET and HEAD
requests. Reject service worker script requests everywhere except
`/potty-sw.js` on a display origin. The worker needs scope `/`.
Return 404 for other paths without a workspace fallback, proxy, cookies
or authentication. The worker handles guest application requests after
the handshake.

Displays under one registrable domain can share cookies. An application
can set a cookie for `apps.example.net` that later displays send and can
read, even though each has its own origin. Before showing reviews from
people who should not affect each other, get the display domain listed as
a public suffix or give each review its own registrable domain. The SDK
never forwards cookies to the guest and cannot block this in the browser.

Keep the workspace policy separate. Its `frame-src` must allow the
display sites. The display's `frame-ancestors` permits only the configured
workspace. Avoid conflicting framing restrictions on display responses.

## Ownership and cleanup

The preview shell waits for the configured workspace origin and the
expected parent or opener to transfer a message port before registering
its service worker. It drops the popup opener before loading the app.
Only the root registration of the installed `/potty-sw.js` is supported.
If installation finishes after the shell has gone, activation checks for
a remaining shell and unregisters when there is none.

The shell and its application iframe share one disposable origin. The
worker checks the active shell and the shell checks the requesting
document's client ID before forwarding a request. Each action affects
only the selected display.

Application navigation repeats as a GET request. A redirect updates the
document's address, so its relative URLs keep working. An HTML form that
navigates with POST receives HTTP 501 and never reaches the guest. Submit
the data with same-origin `fetch` instead.

| Event                                         | Effect                                                                                                                                      |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Navigation inside the application             | The outgoing document cancels its own requests. The shell checks the new document's identity and keeps the same registration.               |
| `refresh()`                                   | The owner cancels old requests and sockets and creates a new frame, channel and readiness promise. The live shell retains one registration. |
| `dispose()` or abort of the owning generation | The owner revokes the channel, aborts in-flight requests and sockets, and removes the frame or signals the popup to stop.                   |
| Popup close or navigation away from the shell | The shell releases the registration on `pagehide` and notifies the owner to revoke the display.                                             |
| Environment reset                             | All displays from the old generation close. Install a replacement on a new origin.                                                          |

Call `dispose()` when removing a display. Await `preview.closed` to
observe release by the owner. Revocation does not wait on browser
storage operations. Registration cleanup is asynchronous. Browsers
control when an idle service worker process exits. An unrelated open
document can stay controlled until it closes. An abrupt browser crash
can also bypass page lifecycle events. Reusing an old origin is unsafe
even after a clean close because application storage can persist.

## Await a refresh

Read `ready` after each `refresh()`. The method starts the replacement
synchronously. It still returns `void`, so code that only requests a
refresh can keep doing that. For a host with a loading indicator, disable
Refresh while a load is pending. A superseded load rejects with an
`AbortError`. Ignore its result if a newer load has started.

```ts
async function reload(view: Preview): Promise<boolean> {
  view.refresh()
  const load = view.ready
  try {
    await load
    return load === view.ready
  } catch (error) {
    if (load !== view.ready) return false
    throw error
  }
}
```

The initial shell handshake has a 15-second deadline. Every application
load has its own 60-second deadline, including refresh. The trusted shell
identifies each replacement frame and reports its revision. A late reply
from an old frame cannot complete a newer load. The loader's entry request
can also fail earlier. A successful load means the entry document was
displayed. A guest HTTP error page remains visible for inspection.

On timeout or transport failure the owner closes the display, cancels
outstanding work and rejects the pending `ready` promise. The running
guest is unaffected. Offer a retry that mounts a new display on a fresh
origin. The [review panel](../apps/review/src/Display.tsx) also observes
`closed` for unexpected disconnection after a successful load.

Deploy the SDK and its installed display assets together. A current host
can load an older unversioned shell once. Its `refresh()` throws because
the old shell cannot identify which frame completed. Reopen on a fresh
origin or install matching assets. A current shell retains the old
acknowledgement format for earlier hosts.

## Verify with synthetic fixtures

Use the project toolchain with the built SDK. Run each browser test
separately.

```sh
node --test testbench/preview-headers.test.ts
node testbench/preview-headers.ts
node --test testbench/preview-refresh.test.ts
node testbench/preview-refresh.ts
node testbench/preview-cleanup.ts
export POTTY_BRANCH_BASE=$(nix-build --no-out-link nix/branch.nix)
node testbench/review-sdk.ts --pack
export POTTY_VITE_BASE=$(nix-build --no-out-link nix/review-vite.nix)
node packaging/review-vite.mjs
node testbench/review-sdk.ts --development
```

The header tests check accepted and rejected origins. The standalone
installer test packs the session package, installs it offline into a
fresh project and typechecks and runs the public Node entry. It checks
the five-file installation and the workspace allowed by the policy.

The refresh unit test queues stale success and failure replies on real
message ports. The refresh browser check mounts the review panel against a
synthetic service, advances the browser clock past a stalled load, then
releases the late response after retry. It also checks that a guest HTTP
502 page and a failed transport receive different treatment.

The cleanup check bundles the current preview sources with a synthetic
application, temporary host and loopback-only browser profile. It verifies
that application navigation, refresh and disposal cancel active requests.
It inspects persistent
registrations from the original browser storage partition using a static
resource at the same origin. The checks include popup closure, reset,
host and shell navigation, an unpaired frame, a secondary registration
attempt and activation without a remaining shell.

The packed consumer test checks that the embedded preview and popup use
different origins, refresh preserves those origins, reset replaces both
with one new origin, and disposal leaves no active registration or
controlled clients. It also checks the guest worker and data reset.

Chromium under Playwright can retain service worker debugger targets
after the active registration and controlled clients are gone. The
raw service worker target count in a [startup report](review-performance.md)
can therefore remain positive after a clean shutdown. The lifecycle
checks inspect registration state and controlled clients separately.
