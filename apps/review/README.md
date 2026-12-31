# Potty review

A browser client for the private Potty SDK. GitHub builds an application
once and a reviewer can run it in a disposable ARM64 Linux guest. The
review site and guest image are installed by a trusted operator. Opening
a link verifies the artifact and shows the commands. Only **Start review**
executes project code. You can preload the interpreter separately.

## Run the sample

Use the repository's [pinned shell and dependencies](../../docs/development.md#toolchain).
On Linux x64, run the following in a trusted checkout.

```sh
pnpm demo:review
```

Open the printed loopback address in a [compatible browser](../../docs/review-browsers.md). The first build
uses Nix to obtain the pinned images. If you already built them, set
`POTTY_BRANCH_BASE`, `POTTY_FASTAPI_BASE` or `POTTY_VITE_BASE` to their
respective output directories. For only the Node sample, run
`pnpm build:review --demo` then `node packaging/review-server.mjs`.
Stop the server with Ctrl+C. A demo build replaces only an earlier
marked demo directory. It creates fresh synthetic review links.

1. Choose **Start review**. Add a 199-character note and then a
   200-character note. The candidate rejects the latter.
2. Choose **Compare base**. Each pane has a separate SQLite store. The
   base accepts 200 characters. Close the comparison.
3. In **Files**, change the limit in `limit.mjs` to 200 and save.
   In **Ports**, restart `api` and try the same note again. The database
   keeps your earlier writes across a service restart.
4. Use **Changes** to inspect and export a unified patch. It applies
   relative to the selected guest files under `server/`. Check paths
   against your checkout before applying it. **Save copy** packages
   selected edits into a runnable file. Reopen it with **Open review**
   to try the fix in a fresh guest.
5. Choose **Fork** to start a second guest with the selected saved files
   and a fresh database. Choose **Reset** to restore the initial state of
   one guest. Stop the review to discard both guests.

On a phone, use **Workbench** to reach Files and **Application** to return
to the preview. In comparison mode you can switch between the two runs or
show both and use **Focus**. Rotate to landscape for side-by-side previews.
From a hardware keyboard, press Ctrl+Shift+F2 then Tab or Shift+Tab to
leave the terminal. Ctrl+S or Command+S saves the selected file. Typing
while it saves leaves a new draft in the editor.

For a faster start while you read the diff, choose **Prepare Linux**.
The guest waits for you to start the PR. You can also choose **Prepare
next** in the status bar to load a second interpreter for a matching
comparison or fork. **Release** frees the waiting guest. Each one uses its
own memory and expires after two idle minutes. In **Live edits**, the
Field notes recipe can load Node.js and Vite ahead of time. A second
prepared guest in this mode works for a live editing fork. Choosing
**Preview** or a different networking mode releases the preparation. See
[eligible launches](../../docs/review-prepare.md).

For multiple services, run `pnpm demo:review:services` and select
**Parcel board** from the example menu. This optional build installs the
example's frozen dependency set with scripts disabled and builds its
ARM64 Go binary with Nix. Use **Scan** and **Continue** to test live
delivery. Select **Split → Ports** to open or restart each service. See
the [compatibility report](../../docs/review-compatibility.md).

For a Svelte frontend backed by Django, SQLite and an ARM64 Rust service,
run `pnpm demo:review:django`. Choose **Clay Club** in the example menu,
reserve a seat, switch to **Split → Ports** and restart `workshops`.
Reset to return the seat. The [standalone example](../../docs/review-django.md)
runs with the same SDK and no workspace UI.

For a server-rendered React application, run `pnpm demo:review:next`
and choose **Night shift**. Let the guest render the Orion Nebula,
choose **Add exposure**, then choose **The Moon** to request a new page.
This optional [Next.js Pages Router example](../../docs/review-next.md)
builds on Linux x64 and starts a production server inside the guest.
Its larger dependencies make the first launch slower.

Use `pnpm demo:review:all` for all examples, public file reuse and
the local Iroh relay. This also requires the pinned Rust toolchain.
None of these optional packages are installed by the ordinary demo.

For Vite, stop the normal review and choose **Live edits**. Type a draft
in the app, then enter this command in the guest terminal.

```sh
sed -i 's/Field notes/New title/' Card.jsx
```

The heading changes while the draft stays mounted. An edit to the
compiled page in normal mode needs a new build. Only the Vite guest
watches JSX modules. Use the example selector to try FastAPI.

[Underlined terminal URLs](../../docs/review-terminal-links.md) open the
matching guest service when clicked or tapped. Keyboard controls below the
terminal offer the same action. Even if you have connected a different API,
these links go to Linux on this device.

Use **Ports → Check ports** to find an HTTP server started from the guest
shell. [Approve a temporary view](../../docs/review-ports.md) to open it
for up to five minutes. Revocation also closes its separate tabs.

The vertical divider supports dragging and the arrow keys. You can show
a terminal alone, inspect logs, add a second display, or move an app
into another tab. The owner tab must stay open. Refreshing a display
leaves Linux running. Service restart and reset invalidate existing
displays and their temporary connections. Use only synthetic inputs.

The [editing guide](../../docs/review-edits.md) covers draft recovery,
mixed binary and text changes, and checking a patch before applying it.

## Repair a failed service

If a service fails its readiness check during startup, the review opens
**Workbench → Ports**. Services labeled **Unavailable** can be repaired.
A dependent service waits until its prerequisites have started. The
other services, terminal, logs and files remain accessible. **Connect**
and live sharing stay disabled until the repair is complete.

When a saved edit prevents a service from restarting, open **Ports → Logs**
for that service, correct the file, save and retry **Restart**. The guest
stays available. A stopped service returns HTTP 503. Requests to other
services can still succeed, although a downstream dependency can fail.
After fixing the first service, restart each waiting dependent in order.
Starting a restart closes existing grants and tabs. A reset restores the
initial files and seed data, including any original failure.

If Linux itself stops unexpectedly, download any open draft in **Files**
before choosing **Start fresh**. This creates a new offline environment
from the original artifact, including when you were looking at a fork.
No previous work, runtime state or requests are replayed. A failure to
boot Linux or install the review returns to the start screen with a diagnostic.

## Open a file or another review

Choose **Open review** to paste a link from this installation, enter the
full review ID, or select a [`.potty` file](../../docs/review-artifact.md).
Inspect the runtime, guest commands and SHA-256 in **Build details and guest
commands**. Verify the digest with someone you trust. A local file has no
publisher identity. The browser reads it in memory and shows its name in
the app. It has no share link, private gateway access or guest egress.
Choose **Close file** after stopping to forget the selection. Reloading
will also drop it. Runtime assets come from this host as usual.

While running, choose **Open another review** (+), inspect the second
review and choose **Start second review** to compare in independent
guests. If a link's optional base expires, you can still start the
selected review and open another comparison manually.

## Work offline

A trusted operator can prepare the [three-file offline kit](../../docs/review-offline.md)
on Linux with `pnpm build:review-offline --out dist/review-kit`. Select a
new directory for each build. Add `--fastapi` or `--vite` for additional
runtimes. Review the image distribution requirements before transferring it.

Verify the launcher digest through a trusted channel, then run
`node start.mjs --verify` and `node start.mjs` inside the kit. Open the
printed loopback address and choose a separate `.potty` file. This mode
has no hosted links, remote grants, developer installs or bundled PRs.

## Connect or share

Use **Connect** in a running review. The host checks a proposed connection
before sending requests. Confirm the role, repository, PR number and
revision of each guest. For local files, check the filename and digest.
The status bar reports active grants. Open **Connect** for each service,
expiry, allowed methods and a live request count. A request can still
fail after authorization. No path, message or response body is stored
for the counter. Choose **Revoke** on a single grant to end it. A completed write may already
have changed data. Use the same care with GET endpoints.

- **Local computer** accepts a single-use code from
  [the native CLI](../../docs/review-connect.md). Use `potty connect`
  to give a local frontend access to one guest backend, or `potty share`
  to direct the browser preview to one local API. Never enter a pairing
  code in the displayed application. The local demo supports this mode.
  Use [`--ws-path`](../../docs/review-connect.md#one-optional-writable-websocket)
  for a writable application WebSocket in the frontend-to-guest direction.
  Approve the exact path in the review page. Each socket opening counts
  once in **Active connections**. Revoke to close both HTTP and WebSocket
  access. Hosted installers must include `--local` for loopback pairing.
- **Another review** appears when two reviews are running. Focus a
  review, choose the service its displays should replace, then select
  the other review's backend. The default allows GET and HEAD for ten
  minutes or less. See [composition](../../docs/review-composition.md).
- **Approved services** requires a trusted
  [policy gateway](../../docs/review-gateway.md) and `--gateway` during
  installation. It only lists exact reviewer and revision matches.

These routes operate on the app's requests. They do not give guest
processes general network access.

For a Linux process that needs a specific public API, an operator can
configure a separate [restricted route](../../docs/review-egress.md).
On a gateway-enabled host, choose **Prepare restricted guest networking**
before starting. Then choose **Connect → Guest outbound** and approve
one displayed path and lifetime. Use the exact HTTP alias in the terminal.
The gateway provides HTTPS to the upstream. Any process in this guest
can read responses or send data in the URL until revocation. A reset
boots a new guest without a grant. Forks start offline.

The optional [public HTTPS profile](../../docs/review-internet.md) lets
guest processes choose public sites for a short time. This requires a
separate operator policy and a second confirmation. Assume code can send
guest data to other parties. Select **Public HTTPS on** to inspect the
requested names or revoke access.

**Share** copies a link to the original immutable review. For a live
session use `pnpm demo:review:share` with the
[Iroh build tools](../../examples/iroh/), or build the Iroh assets with
`pnpm build:iroh` and configure `--relay https://relay.example.org`
on your own site. A relay needs to accept the trusted site's exact origin.
The local demo relay is for two browsers on the same machine.

1. The owner chooses **Share → Share live application**, checks the
   service and permissions, then chooses **Create my ID**.
2. The recipient opens the host, chooses **Join live preview** and
   chooses whether to **Allow this app to send changes** before creating
   their ID. They need no VM. Both reviewers compare complete public IDs
   through an authenticated channel.
3. The sender chooses **Allow peer** first. The recipient then chooses
   **Pair and open**. The sender must keep the original tab open. The
   recipient sees **Reads only** unless both people allowed writes.
   Even a GET can change state on some services.

The live view includes the compiled frontend, its static files and routes
to one direct guest service. It excludes other grants, terminals and
the Vite development server. Pairing never exports a checkpoint. Either person can end the pairing. The live monitor closes the other
view or revokes the grant when it detects the loss, even without a new
application request. Remote clients can retain replies they have received.
See [peer grants](../../docs/review-peer.md).

## Embed without this app

The app consumes the same packed exports as
[the standalone example](../../examples/sdk-environment/) and
[the composition example](../../examples/review-composition/).
The build rejects direct imports of private runtime modules from this
client. Use `@potty/session/environment` without any UI, or mount a
disposable display from `@potty/session/preview`. Use the separate
[React preview adapter](../../docs/react-preview.md) for a declarative
display, or `@potty/react` for a terminal renderer. React, this review app,
GitHub, bridges and graphical Linux are all optional.

## Install on your own sites

Run the build on a trusted installer, outside the PR. Use a new output
directory. This example includes the optional development and Python
images. Omit those flags for smaller installations.

```sh
pnpm build:review --host https://reviews.example.org \
  --preview 'https://{slot}.apps.example.net' \
  --out dist/review-site --vite --fastapi
```

Keep images private until the [source and notice review](../../docs/review-sources.md)
is complete. Use a provider with byte-range support, explicit content
types, wildcard HTTPS for disposable hosts and control over response
headers. Check the actual cookie boundary against the public suffix list.
Never use a preview subdomain of the trusted site. Do not rely on the
installer's basic hostname check alone.

- Serve `host/` at the trusted origin root. Use the exact headers from
  `headers.json` under `host`. Serve JavaScript as `text/javascript`,
  WASM as `application/wasm`, CSS as `text/css` and JSON as
  `application/json`. Prevent MIME sniffing. Revalidate HTML, config and
  scripts. The optional precompressed `.br` files must negotiate Brotli
  using `Accept-Encoding`, `Vary` and `Content-Encoding`. Serve
  `.erofs` without transfer compression, with exact 206 and Content-Range.
- Serve **only** `preview/` on the wildcard site. Use the headers under
  `preview`. Map `/__potty/` to `/__potty/index.html` without redirection.
  Serve `/potty-sw.js` as a root service worker. Return 404 for other
  paths outside the installed files. Do not proxy requests to other
  services, set cookies, add analytics, return a fallback HTML page or
  enable WebSocket upgrades. Each display uses a fresh random hostname.
- Publish [application artifacts](../../docs/review-artifact.md) to
  `/reviews/` using the [trusted publisher](../../docs/review-ci.md).
  Serve both metadata and binary with `Cache-Control: private, no-store`.
  Authenticate private reads separately from public delivery. Do not
  upload private reviews to an unauthenticated static bucket.
- A link is `/?review=METADATA_DIGEST`. Add
  `&base=BASE_METADATA_DIGEST` for another revision from the same
  repository. `&view=app`, `&view=terminal` and `&view=split` select
  the initial layout. None grants permissions or starts a process.
- The optional `--pack` builds [verified startup packs](../../docs/review-warm.md).
  Ordinary disk reads remain available. No live VM memory is distributed.
  With `--segments`, [first-use packs](../../docs/review-segments.md) let
  Linux read verified pages before the rest of the pack arrives.
  Use `--optimize` for the same packs with denser Brotli on packs and
  WASM. The [Nginx include](../../docs/review-nginx.md#compress-large-assets-once)
  negotiates compressed responses and preserves byte ranges.
- To try the [alternate Node disk](../../docs/review-node.md) locally,
  run `pnpm demo:review:fast`. This builds only the compiled Node example.
  It streams verified startup parts and reuses public file layers. Use
  `pnpm build:review-fast` for the same build without a listener. The
  first build spends several minutes preparing compressed files.
  Keep the original site for links without reliable Brotli support.

The browser needs WebAssembly JSPI, service workers and cross-site frame
storage. Chromium has the broadest test coverage. The offline example
also passed on Firefox and WPE WebKit for Linux. Firefox requires
explicit Fetch uploads for writes. See the [browser matrix and
limits](../../docs/review-browsers.md). Restrictive settings can prevent an
embedded preview. Mobile verification uses an emulated viewport. Treat
application content and terminal output as untrusted. Never type secrets
in either. Expiry prevents new authorized reads but cannot recall bytes a
reviewer already received.
