# Build an external terminal with Potty

The private SDK has two separate jobs. Potty owns the guest, worker, PTY
and terminal emulator. The host app owns the command composer, presentation,
history, search and selection. [Try the small browser app](../examples/sdk-shell)
or run `pnpm bench:sdk-shell` in a Potty checkout.

To run an application alongside its terminal, see [Embed a runnable
review](review-sdk.md). It covers standalone and React views, lifecycle
ownership and the Node builder. Terminal-only clients can keep using
the entry points below.

## Choose a surface

| Need                                                    | Entry point                                               | Owner                                                |
| ------------------------------------------------------- | --------------------------------------------------------- | ---------------------------------------------------- |
| Read project jobs over SSH                              | [CLI JSON contract](cli-contract.md)                      | The existing manager owns tasks and retained results |
| Connect to an existing project                          | `hostWorkspace(link)` from `@potty/session`               | The gateway controls access                          |
| Open an ordinary guest with multiple PTYs               | `createGuest(options)` from `@potty/session/guest`        | The returned workspace owns this guest               |
| Run foreground commands in one persistent offline shell | `createCommandShell(options)` from `@potty/session/guest` | The returned shell owns this guest                   |
| Draw a host or guest session                            | `openTerminal(workspace, options)` from `@potty/session`  | The caller owns the attachment                       |
| Borrow a running terminal                               | `PottyPanel` from `@potty/react`                          | The panel owns its view only                         |

Existing workspaces, task transcripts, OSC 133 hints and panels opened
by session ID continue to work. A custom shell previously needed a private
PTY adapter, worker plumbing and its own command parser. The new shell
provides those in one experimental, framework-independent entry point.
It has no network, agent, guest disk image, mount or checkpoint options.

## Install one matching build

[Pack the private packages](react-workspace.md#build-and-install-the-sdk-packages)
from the same revision. The archives include ESM and TypeScript declarations.
Pin the revision and keep the archives together. Several development builds
share a candidate version. Treat the guest worker protocol as internal and
replace the JS, worker, WASM and notices together, including in browser caches.

A host-only app can import `@potty/session` without loading React, a worker
or WASM. A guest needs a JSPI-capable browser. In a **Node build script**,
install just the offline guest assets under an existing static directory.

```ts
import { copyGuestAssets } from '@potty/session/assets'

await copyGuestAssets('public/potty')
```

The destination must be new. Use a fresh build directory. Serve the result
at `/potty/` on the same origin, with JavaScript and `application/wasm`
MIME types. This entry point stays out of browser bundles. The separate
[`@potty/browser` archive](../packaging/SDK.md) serves standalone web clients.
It does not include these session packages.

## Submit commands

```ts
import { createCommandShell } from '@potty/session/guest'

async function inspect(status: HTMLElement, output: HTMLElement) {
  const shell = await createCommandShell({
    assets: '/potty/',
    initialSize: { cols: 88, rows: 24 },
  })
  const off = shell.onCommand((event) => {
    const state = event.type === 'started' ? 'running' : event.outcome
    status.textContent = event.id + ' · ' + state
  })
  try {
    const change = await shell.run("cd /tmp\nname='cedar'")
    if (change.outcome !== 'succeeded') return
    const result = await shell.run('echo "$name"\npwd', { capture: true })
    const copy = result.output
    output.textContent =
      copy.kind === 'text'
        ? (copy.truncated ? '…' : '') + copy.text
        : 'No text · ' + copy.reason
  } finally {
    off()
    await shell.dispose()
  }
}
```

Keep a long-lived shell in the owner of the whole interaction. Connect
a stop button to `shell.interrupt()` while a command runs. Attach the
renderer to `shell.terminal` once.

- One submission can contain multiple lines, quotes, functions and here
  documents. Use LF and at most 65,536 UTF-8 bytes of well-formed text,
  without NUL. Empty or whitespace-only submissions are rejected.
  The built-in interactive shell starts in `/work` in a fresh guest.
  Working directory, variables and the previous exit status survive.
- The worker sends source over guest pipes. Keystrokes go to the
  foreground program. Each submission starts with unread typeahead
  discarded, a primary screen, standard rendition and a visible cursor.
  The emulator retains preceding screen contents and bounded scrollback.
- Submit one command at a time. Invalid, concurrent or closed-shell
  calls reject before dispatch. Submitted work gets an opaque ID and
  one completion, even if a start could not be observed. Start and
  completion survive screen coalescing. A live subscription has no
  history and receives no source or captured text. The shell supports
  eight command listeners. Unsubscribe when leaving a view.
- `source: 'shell'` means a **forgeable shell report**. It includes the
  reported final `cwd` and `exitCode`. Status zero means `succeeded`.
  Code 130 after the worker accepted Ctrl+C is classified as
  `interrupted`. Other nonzero statuses mean `failed`. This is a UI
  inference. Programs can handle Ctrl+C, ignore it or return 130 directly.
  Duration runs from the observed start, or submission if unavailable,
  until the client settles the operation.
- `source: 'unknown'` has null exit code and directory. Shell loss, a
  missing or invalid boundary, worker failure, disposal or a timeout
  can leave the outcome unknown. The dedicated guest ends in these
  cases. No request is retried. Reconcile any effects before resubmitting.
  The default timeout is five minutes from submission. Pass `timeoutMs`
  from 1 through 2,147,483,647 for a longer interactive session or a
  shorter deadline. Browser timer throttling can delay expiry.
- `signal` cancels startup, including the initial attachment. Once open,
  `dispose()` revokes input, discards pending delivery and stops the
  worker. It is safe to call twice. All guest files are temporary.

The outer shell owns the prompt and command channel. Replacing it with
`exec`, calling `exit`, changing prompt handling or redirecting the shell's
own descriptors can end the guest or prevent a report. A PTY exit event
describes the shell process. It cannot certify which submission finished.
Use a subshell such as `(echo saved > /tmp/note; exit 7)` for a script
that should exit independently. Nested interactive programs such as
`sh -i`, `vi` and `top` can use the live PTY.

For trusted job state, look up the specific manager task or receipt using
the [CLI contract](cli-contract.md). Never authorize anything from a
prompt, text, directory, [OSC 133 observation](commands.md) or command
event. Even a matching marker can be forged by code in the guest.

## Decide whether to capture

Capture is off unless the submitter supplies its own `capture: true`
option. The terminal remains visible either way. Only the return value
of `run` contains the separate, ephemeral copy. Potty creates no guest
transcript history or manager job. Keep output out of telemetry and render
it as literal text. Treat command metadata, frames and user input as private.

| Result                       | Meaning                                                                                                          |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `kind: 'text', scope: 'pty'` | Strict streaming UTF-8 with CRLF normalized to LF, including an empty string for no output                       |
| `truncated: true`            | Only the tail fits in 65,536 UTF-16 code units. A split surrogate is discarded                                   |
| `reason: 'disabled'`         | Capture was omitted                                                                                              |
| `reason: 'nonlinear'`        | Controls, screen operations, invalid UTF-8 or an incomplete stream prevent plain text                            |
| `reason: 'ambiguous'`        | Evidence of another writer or an inconclusive ownership check disabled this copy and future capture in the shell |
| `reason: 'unknown'`          | No reliable completion was observed                                                                              |

The copy covers the PTY interval. It can contain stdout, stderr, echoed
input and output from other processes. Potty checks background jobs,
additional holders of the PTY device or controlling terminal and bytes
between commands. These checks can miss a short-lived writer or a process
that opens the PTY later. A program can also forge a boundary. Avoid
capture for secrets, untrusted programs or workloads requiring process
isolation.
For interactive screens render the snapshot. Never infer logical command
output from the visible grid or concatenate screen updates.

## Share one attachment

```ts
import { keyEvent, openTerminal } from '@potty/session'

const handle = await openTerminal(workspace, { sessionId })
const unsubscribe = handle.subscribe((event) => {
  if (event.type === 'snapshot') draw(event.snapshot)
  if (event.type === 'notice' || event.type === 'error') warn(event.message)
})
const key = keyEvent({ key: 'ArrowLeft', code: 'ArrowLeft' })
if (key && !handle.send(key)) warn('Input refused')
unsubscribe()
// Pass the handle to <PottyPanel terminal={handle} /> and back.
// Only the owner calls this after all renderers are finished.
await handle.detach()
```

For a command shell, use the existing `shell.terminal` in place of
`openTerminal`. It has no detach operation. Mount just the selected
renderer. Swapping the view leaves the PTY, attachment and controller
unchanged. See [the React example](../packages/react/README.md#switch-views-on-one-attachment).
For an independent read-only attachment on a workspace pass
`{ sessionId, observe: true }`. Only the controlling attachment can send.
Always await its detach before taking control again.

- Subscriptions synchronously replay ready, the latest decoded snapshot
  and a final event if present. A view gets its own copy. At most eight
  views subscribe to a handle, including the shell's lifecycle listener.
  A throwing live listener is removed. Input is revoked before terminal
  callbacks and the last screen precedes the final event. A shell can
  exit while idle. Disable new submissions on terminal exit or error and
  preserve the last completed result.
- A snapshot replaces the whole visible grid. Place sparse cells by
  zero-based row and column. Respect width 2, skip width 0 continuations,
  fill gaps, apply colors and styles and mask invisible cells. Do not
  display raw `visibleLines` in place of masking. Check `cursorVisible`,
  cursor coordinates, `mouseTracking` and `isAltScreen`.
- Use `keyEvent` on keydown. Send corresponding releases, committed IME
  text as `input`, clipboard text as `paste`, focus changes and mouse cell
  coordinates. Potty performs mode-specific encoding. Resize uses columns
  and rows, with optional pixel and appearance measurements. For command
  shells send keystrokes only after start. Save
  `terminal.commandId` when beginning any asynchronous input and discard
  the input if that ID changes. Require a matching accepted press before
  sending a repeat or release. Clear held keys on blur and when changing
  commands or renderers. Resize and scroll also work while idle.
- `send` returning true means local acceptance. One guest action per
  attachment awaits a worker reply. The ordered queue holds up to 512
  actions or 65,536 UTF-8 JSON bytes including that action. A text action
  can contain up to 16,384 UTF-8 bytes. Malformed actions can throw.
  Handle false returns and notices. A worker acknowledgement indicates
  handling at that boundary, without proving PTY delivery, program
  consumption or command completion. Never replay uncertain input.

## Add images to a custom renderer

`PottyPanel` already displays inline graphics. For a DOM grid, stack two
transparent canvases and the text grid in one positioned container. Put
the grid between the canvases, give both canvases `pointer-events: none`
and size both backing stores to the same measured pixel dimensions.
Draw the terminal's default background on the container. The SDK draws
explicit cell backgrounds, so leave the text grid transparent.

```ts
import {
  createGraphicsRenderer,
  type Snapshot,
  type TerminalView,
} from '@potty/session'

export function showTerminal(
  terminal: TerminalView,
  below: HTMLCanvasElement,
  above: HTMLCanvasElement,
  drawGlyphs: (screen: Snapshot) => void,
) {
  const layers = createGraphicsRenderer(below, above)
  const stop = terminal.subscribe((event) => {
    if (event.type !== 'snapshot') return
    layers.render(event.snapshot, '#d8e4ed')
    drawGlyphs(event.snapshot)
  })
  return () => {
    stop()
    layers.dispose()
  }
}
```

Call the returned cleanup before switching to `PottyPanel`. Keep the same
terminal handle. Send [cell pitch and pixel coordinates](terminal-input.md)
from the active controller. Limit backing dimensions on small devices and
redraw the latest snapshot when the backing size changes.

`snapshot.graphics` is optional. Its images have pixel dimensions and
immutable RGBA tiles. Each placement identifies an image, a source crop in
pixels and a destination in fractional cells with a signed layer. Pass
every snapshot to `render`, including frames with no images so stale
surfaces are cleared. Treat tiles and all visible frames as private.
[Graphics limits and transport](terminal-graphics.md) explains the
supported commands, color space and recording policy.

## Migration checklist

ShittyUI is the first external use case. Its native reader remains independent.
Use the [versioned fixtures](contracts/cli-v1.json) for read-only job and
result checks. The browser project reader can keep its public workspace
and React imports. For the offline terminal, replace private build paths
and local declarations with packed imports, use the asset installer and
replace direct kernel, emulator and shell-boundary handling with
`createCommandShell`. Use the result ID to associate an interaction with
its display label. Keep conversation history, selection and navigation
in the application. Review outer-shell exit and capture semantics before
removing the previous adapter.

The [acceptance consumer](../testbench/sdk-shell.ts) imports no application
code. It compiles from relocated packages and exercises the two renderers
at desktop and mobile widths. The native SSH client, installed applications
and physical devices are separate checks.
