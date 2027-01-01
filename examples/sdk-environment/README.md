# Embed a review

[main.ts](main.ts) is a small standalone browser app. It consumes only
the private `@potty/session` package. The app supplies its own controls
and can use the environment without a display or the display with any
provider implementing `fetch(request, service?)` and an `AbortSignal`.

The host checks [browser capabilities](../../docs/review-capabilities.md)
before loading a review. A host that needs only the offline shell can
check `execution` independently of `display`.

Build the packed SDK in the repository toolchain and run the external
consumer check with a local synthetic image and Chromium.

```sh
pnpm build:sdk
POTTY_BRANCH_BASE="$(nix-build --no-out-link nix/branch.nix)" node testbench/review-sdk.ts
```

The check packs the package, typechecks and bundles the app outside the
workspace, installs the assets, and serves the guest and display from
separate loopback sites. It opens the same service in an embedded frame
and another tab, edits the database, tests denied access, refreshes the
frame, resets the guest and disposes the owner.

For a local file the consumer can skip the publication service entirely.
Use `node testbench/review-sdk.ts --file` for the packed consumer test.

```ts
import { inspectArtifact, readArtifact } from '@potty/session/environment'

const artifact = await readArtifact(file, { signal, sha256: expectedDigest })
const manifest = inspectArtifact(artifact.bytes)
```

The optional expected digest should come from a trusted source. With no
expected digest, the SDK still checks the 64 MiB limit, exact length and
artifact format. The calculated digest identifies the bytes, and offers
no publisher authentication. Check the manifest against your installed
disks and ask the user before starting an environment. This example
assumes a Node review that matches the installed demo configuration.

## Keep selected edits

The embedder chooses which saved edits to export. The sample's
**Download edited title** button copies just one file into a fresh
artifact. The existing display and guest continue running independently.

```ts
import { deriveArtifact } from '@potty/session/environment'

const signal = environment.signal
const files = await environment.files()
const title = files.find((item) => item.path === 'Card.jsx')
if (!title) throw Error('This review has no title module')
const edited = await deriveArtifact(artifact, [title], signal)
```

`edited.bytes` is a standalone .potty file. Use `edited.sha256` for
a later integrity check. Only replacements listed by the manifest are
accepted. Both the input and result are bounded to 64 MiB with at most
1 MiB of editable files. Keep the original file and selected replacements
under your own access policy. Inspect them for secrets before sharing.
See the [review editing guide](../../docs/review-edits.md#save-a-runnable-copy).

## Installation contract

Install the guest worker and WASM under the trusted application's
`/potty/` directory. Serve the assets produced by `copyPreviewAssets`
at the root of a **separate, dedicated cookie site** with wildcard TLS.
Allocate a fresh unpredictable hostname for each display. Do not mount
operator APIs there or reuse those hostnames for any other purpose.

```js
import { copyGuestAssets, copyPreviewAssets } from '@potty/session/assets'
await copyGuestAssets('host/potty')
await copyPreviewAssets('preview', {
  hostOrigin: 'https://reviews.example.org',
})
```

The host supplies a trusted disk plan, publication metadata and a
preview pattern such as `https://{slot}.apps.example.net`. Serve the
bootstrap with restrictive headers and allow only the installed files.
See [the loopback server](../../packaging/review-server.mjs) for an example.
Only the trusted owner reads the review bytes. A review ID names immutable
[metadata and an artifact](../../docs/review-artifact.md). Authenticate
private reads independently. Avoid caching private responses.

## Lifetime and trust

Call `start()` on an explicit user gesture. A successful `preview.ready`
means that the entry document was supplied. The consumer can track
application-specific readiness separately. Call `openPreviewTab` from
a user gesture. It can throw if popups are blocked. The owner must stay
open. Use `preview.refresh()` to replace the document, `preview.dispose()`
to release a display, and `await environment.dispose()` to end the guest.
A service restart or reset revokes the previous generation including
displays. Use a fresh display for the new generation.

By default `start()` requires all declared services for this mode to become
ready. CI and automated compatibility checks should keep this behavior.
A trusted interactive host can pass `startup: 'inspect'` to
`createEnvironment`. Then `ready` means the Linux workspace is usable,
even when a known process fails its readiness check. Read
`environment.unavailableServices()` before attaching external services or
showing a success indicator. The guest stops each failed service, skips
its dependents and continues with independent services. The installer,
disk, transport, worker and cleanup checks stay strict.

For repairs, start with the first unavailable service. Inspect its log and
selected files, save the fix and call `restart(name)`. Retry the remaining
unavailable services in order, even those skipped on the first attempt.
A blocked restart is refused before it touches running services. A fork
inherits the startup policy. A reset returns to the original files, which
can restore a broken service.

If `await environment.restart(name)` rejects, check `environment.state`.
When it is `ready`, inspect `unavailableServices()` for stopped services,
show their output using `openLog`, edit the files and retry or reset.
Requests for a stopped service return 503. The list records startup and
restart results. Check ongoing availability with service-specific probes.
On a worker failure the generation ends before terminal error callbacks,
and `onState` reports `failed`. Dispose the owner. Never retry a write
automatically. Lower-level `createGuest` consumers can observe worker
termination with the guest's `stopped` signal.

The app can send untrusted HTTP requests to the services granted to its
display. It can modify its own storage and document, including the
disposable display site. Its data is untrusted. Never enter secrets or
load private credentials there. The trusted owner's origin, worker,
network policy and filesystem APIs stay outside the display. The browser
must permit cross-site frames with service workers in the embedded
context. A browser policy that disables them can block the embedded view.

## Detached editor panels

Each trusted editor window imports `mountPreview` from
`@potty/session/preview` and calls it in the document that owns its
container. The first call can live in the main editor and a second in a
same-origin pop-out. Passing the pop-out's element to the opener's copy
of `mountPreview` throws before loading any display. For an application
tab without editor controls, use `openPreviewTab` directly.

Keep the environment in the editor that created it. The pop-out can
borrow a request provider tied to the same generation, including the
optional WebSocket handler for hot reload. Give every display a fresh
isolated origin. Dispose the panel when its host closes, observe its
`closed` promise there and abort the owner's environment on `pagehide`.
Only trusted, same-origin editor code should ever receive the provider.
The displayed application remains on its own site.

The [standalone editor test](../../testbench/review-embedding.ts) mounts
two documents under a nested host path, refreshes them and changes their
selected services independently. The [packed guest test](../../testbench/review-sdk.ts)
also checks that Vite hot updates arrive in both documents while each
retains a different unsaved note.

## Optional preparation

**Prepare Node** demonstrates a [one-use prepared interpreter](../../docs/review-prepare.md).
It receives a trusted disk and a target supplied by the host. The example
waits until **Run** to request the review and send it to the worker.
Use `node testbench/review-sdk.ts --prepared --pack` to exercise this path.
In development mode **Prepare Vite** starts the fixed Node and Vite
interpreters for Field notes. Use `node testbench/review-sdk.ts --prepared --development`
after preparing the Vite guest. Both modes defer reading application
bytes until the user chooses **Run**.

## Progress and runtime storage

Pass `onProgress(step)` to `createEnvironment` to show the current operation
in the host's UI. The public `ReviewStep` union names asset verification,
boot, optional interpreter preparation, staging, service launch, a local reset point, restoration and
attachment. Callbacks report the beginning of a step. Work can overlap
and steps can repeat or be skipped. Use the promise returned by `start()`,
`reset()` or `restart(name)` to signal completion. A fork takes its own
callback. The events contain no filenames, guest output, identity or
network information.

The default SDK uses Cache Storage for the public runtime's installed
WASM and disk blocks, keyed by their verified content digest. Use only
public images. A cache hit must pass length and integrity checks again.
Unavailable storage, quotas and eviction leave ordinary network reads
available. Opportunistic cleanup retains up to 512 blocks and four
modules, with transient overhead while writes settle. Pass `cache: false`
to skip those reads and writes. The review publication, selected files,
database and reset point never enter this store.
