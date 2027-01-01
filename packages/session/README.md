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

Shells that emit OSC 133 can supply up to 16 recent command statuses on
`event.snapshot.commands`. Treat these as untrusted display hints. See
[shell command status](../../docs/commands.md) for a Bash example.

Use [agent sessions](../../docs/agent-sessions.md) to grant revocable input
on one existing shell. The host app must approve every proposal. Keep
the workspace and takeover controls in trusted app code.

For a custom renderer, `openTerminal(workspace, options)` returns one
attachment with decoded snapshots. A parent can share it with a borrowed
[`PottyPanel`](../react/README.md#switch-views-on-one-attachment).
For a custom DOM grid, place the text between two transparent canvases and
call [`createGraphicsRenderer`](../../docs/external-sdk.md#add-images-to-a-custom-renderer)
for the image planes. The renderer never takes control of the PTY.
See the [external SDK guide](../../docs/external-sdk.md) for input,
ownership and migration details.

## Runnable applications

[Embed an offline review](../../docs/review-sdk.md) with
`@potty/session/environment`. It owns the guest. Borrow its `workspace`
for existing terminal attachments or use the named services headlessly.
Mount HTTP views or open new tabs with `@potty/session/preview`. A host
can supply its own request provider and lifetime signal.
[Check browser features](../../docs/review-capabilities.md) before launch.

[Build a review](../../docs/review-build-sdk.md) in Node via
`@potty/session/build` and install assets with `@potty/session/assets`.
See the [independent consumer](../../examples/sdk-environment) for a
host with no framework or GitHub dependency. The optional [graphics
experiment](../../docs/graphics-sdk.md) has its own worker entry.

## Browser Linux

In a Node build script, install the matching worker, both WASM modules
and their notices together. Choose a new directory under an existing
parent. The installer refuses an existing path, including a symlink.

```js
import { copyGuestAssets } from '@potty/session/assets'

await copyGuestAssets('public/potty')
```

Serve the directory at the same-origin path `/potty/`. Serve .mjs as
JavaScript and .wasm as application/wasm. Use a JSPI-capable browser.
Keep the installer out of browser bundles. Host-only apps need just
`@potty/session` and can omit the guest assets entirely.

```js
import { createGuest } from '@potty/session/guest'
const workspace = await createGuest({ assets: '/potty/' })
const id = await workspace.start({ name: 'Sandbox' })
```

For an experimental persistent command shell, call `createCommandShell()`
from `@potty/session/guest` instead. It owns one offline guest, supplies
a borrowed `terminal` and accepts one foreground submission at a time.
[Shell reports](../../docs/external-sdk.md#submit-commands) are untrusted.
See [capture limits](../../docs/external-sdk.md#decide-whether-to-capture)
before requesting output.

For a full-screen application, pass `initialSize: { cols: 100, rows: 30 }`
to `createGuest` before the first draw. New PTYs default to 80×24 and
accept 2–240 columns and 2–100 rows. Subsequent resize events still apply.

Guest `send()` accepts actions in order. Each writable attachment queues
up to 512 actions or 65,536 bytes of UTF-8 JSON, including one action awaiting
a worker reply. If this queue fills or the worker already has 240 pending
requests, `send()` returns `false` and emits an `Input queue full` notice.
Show the notice and check the current line before submitting more input.
An accepted action can still fail in the worker. A worker acknowledgement
indicates that it handled the action. It cannot confirm shell execution.

Await `detach()` before taking control again. It waits up to four seconds
for accepted input and release. A failed send or timed-out handoff discards
unsent actions. Check the shell state before retyping. The client never
replays uncertain input. Observers and released attachments cannot send.
See the [terminal input checks](../../docs/input-load.md#guest-keyboard-and-handoff)
for the delayed-reply and handoff tests.

To install a trusted static ARM64 Linux executable, pass
`tools: [{ name: 'dispatch', url: '/after.bin', sha256 }]`. Supply the
expected lowercase SHA-256 digest from a trusted build. The worker checks
the same-origin download before making it executable. After user approval,
call `workspace.create(receive, { argv: ['/tmp/potty-bin/dispatch'] })`.
Keep `tools` separate from `workFiles`. See the [comparison page](../../apps/workspace/src/preview.ts).

Set `sessionLimit` in `createGuest` or call `await workspace.setSessionLimit(6)`
on a running guest. The default is 4 and the accepted range is 1–8.
Read the effective value from `(await workspace.list()).sessionLimit`.
Lowering the limit keeps live and detached sessions available and blocks
new shells and jobs until fewer than that many remain. Each guest starts
with its own setting. For a host workspace use `potty limit` on the host.

By default the base image has a shell, 384 MiB of guest memory and no network.
A reload ends the guest and discards files. Separate sessions share the guest
filesystem. Run only trusted workloads. A browser tab does not expose a host
shell. Disposing this workspace terminates the worker and its guest.

For the built-in offline image, pass `workFiles: []` to start in a writable
`/work`, or supply an array of `{path, bytes: Uint8Array}` to seed files.
The host can call `await workspace.readWorkFiles!(['src/main.c'])` to copy
selected regular files. Use relative paths without hidden components.
Keep selections within 32 files and 1 MiB total. The live mount limits
each file to 1 MiB, with up to 64 regular files, 512 entries and 32 open
handles. No host directory is mounted.

After review, use `runGuestRecipe('cmp', files, {signal})` from
`@potty/session/guest` to compare `expected.txt` and `actual.txt` in a fresh
offline worker. The `sort` recipe expects `input.txt`. Supply printable
ASCII lines with LF endings and at most 64 KiB of input. The promise
returns `{exitCode, stdout}` on normal exit. Each call stops its own guest.

The `filter` recipe executes a shell script. Supply `filter.sh`,
`input.txt` and `expected.txt` in that order. Show the exact script and
input for approval before each launch. Only the first two files enter
the guest. Check for exit zero and compare stdout with the expected bytes
outside the guest. See [filter review](../../docs/filter.md).

For a coding tool, serve a trusted Unkernel-compatible aarch64 image with the
tool installed, using HTTP range requests. For model requests, use the
private `@potty/network` package with a paired same-origin gateway.
Pass `network: gateway({ token })` to `createGuest` and configure the CLI
to use `http://127.0.0.1:8123/v1`. The bridge only accepts fixed-length
HTTP/1.1 POST requests to `/v1/responses`. The guest image needs BusyBox
nc with persistent listen support and kwbox vsock. All processes in this
guest can use this route. Keep the provider API key on the server.

The experimental `app` option starts an HTTP server from a `.tar.gz` bundle
with a known SHA-256, in a guest without networking. `workspace.app.serve(port)`
answers requests from one preview page, and `workspace.app.reset()` restores
the first ready state. Reset revokes all previously served ports, including
uploads still in transit. After it resolves, give the new page a fresh port
with `serve`. The guest image must contain the server's runtime.
See the [branch preview](../../examples/branch/README.md).

To connect two browser guests, see the [Iroh demo and SDK example](../../examples/iroh/README.md).
The optional `iroh` configuration selects one relay, role and TCP port.
Check each guest's `workspace.iroh.id` over a trusted channel before calling
`await workspace.iroh.pair(remoteId)`. Each guest accepts one ID until disposal.
The separate build supplies `iroh.js` and `iroh_bg.wasm` next to `worker.mjs`.

For optional general networking, configure your own Wisp endpoint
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

## Connect a separate app or device

Run `potty web --port 49152 --app-origin http://127.0.0.1:5173` on the
execution host. Supply the exact trusted application origin. The gateway
still listens only on 127.0.0.1. Authorizing an origin retains the token
requirement. A browser may also prompt for local network access.

For a separate device, use your existing SSH account from that device.
Keep the same loopback port on both ends so the Host and Origin checks match.

```sh
ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:49152:127.0.0.1:49152 user@host
```

Open the private link printed by the gateway in the device browser, or pass
it privately to `hostWorkspace(link)` from `@potty/session` in the trusted
app. Anyone with the link and gateway access can operate shells. Never
store it in a build, address bar query, log or browser storage. Never
expose the gateway listener to the LAN. Use the same user and project on
the execution host to rejoin an existing manager. Run a separate manager
with `potty serve` if it needs to outlive the gateway.

On a standalone gateway add `--allow-tasks` to allow explicit argv launches
such as `workspace.start({ name: 'Tests', argv: ['/usr/bin/make', 'test'] })`.
Regular interactive shell access already permits running commands.

For a running standard Obsidian plugin use `potty web --obsidian --project
/absolute/vault --port 49152`. This joins only its existing manager. Select
**Switch terminal session** to watch a busy browser session. Detach in
the browser and select it again in Obsidian to take control. Closing the
pane releases control. A standalone project and a vault have separate
session lists. Browser-only guests remain in the owning tab.

## Read a project job

For a project gateway explicitly started with `--allow-tasks`, call
`hostWorkspace(link)` with its private loopback link. The task option grants
both execution and access to retained text, which can include sensitive data.
Keep the link in memory. Running a job is an explicit user action.

```js
const workspace = hostWorkspace(link)
const id = await workspace.start({
  name: 'Check',
  argv: ['/bin/echo', 'done'],
  capture: true,
})
// Later, also from a fresh authorized client of this project
const job = (await workspace.list()).history?.find((row) => row.id === id)
if (job?.captured) {
  const result = await workspace.transcript(id)
  if (result !== null) showText(result.text, result.truncated)
}
```

Check the job summary for its exit code and signal. A missing transcript
does not indicate success or failure. Eviction can occur between listing
and reading. The browser guest does not offer project transcript capture.
See [retention and limitations](../../docs/specs/job-transcripts.md).
