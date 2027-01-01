# Potty architecture

The execution host owns each live session. A client can detach and return
while that host keeps the process alive. The [roadmap](../ROADMAP.md)
describes the `1.0.0-rc.x` workstreams and candidate explorations. Potty is
currently a private `1.0.0-rc.x` candidate.

## Where a session runs today

| Execution host | Session owner                                                                                                                        | Lifetime                                                                                                                                |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| Local project  | The Node manager in `packages/sidecar` starts one worker per session. Each worker owns a pseudo-terminal (PTY) and a Ghostty engine. | A shell can outlive its clients while the manager and worker run.                                                                       |
| Obsidian vault | `apps/obsidian` uses the same sidecar in a separate vault namespace.                                                                 | Closing a pane detaches its view. The vault manager retains the session.                                                                |
| Browser guest  | A dedicated worker in `packages/session` runs Unkernel Linux with a PTY and Ghostty engine per session.                              | Sessions share guest files and permissions. Reload loses processes and unsaved files. The offline workspace can restore selected files. |

The CLI and Obsidian connect to their managers over private Unix sockets.
The [web gateway](platform.md#hosts-and-embedding) connects browsers and
the Linux desktop window to a host manager. It checks the host, origin and
token on loopback. Treat the private link as a shell credential. A clean
host shell still has the account's filesystem permissions.

The [session SDK](../packages/session/README.md) exposes the same workspace
operations for the gateway and the browser guest. A session ID identifies
the live session. Each attachment gets a temporary channel. At most one
attachment controls input and PTY size. Others can watch. See
[session recovery](session-recovery.md) for reconnect behavior.

## What crosses the boundary

- **Input and display.** `packages/client-core` handles browser input and
  rendering. `packages/react` supplies views for apps such as
  [the workspace](react-workspace.md). The engine parses PTY output and
  produces screen snapshots. `packages/protocol` defines messages and
  validators. The [web transport](performance.md#browser-transport) can
  send changed rows against an acknowledged screen. The client rebuilds
  the full snapshot before delivery.
- **Results.** Use the execution host's process exit status for a job.
  [Shell reports](commands.md) are untrusted display hints. Recordings
  preserve visible frames and [optional job transcripts](specs/job-transcripts.md)
  retain bounded text. Neither can restart a process.
- **Access.** Guest networking starts disabled. A trusted app can enable a
  model gateway through `packages/network` or connect a guest to a private
  network through [NetBird and its Unkernel adapter](netbird-architecture.md).
  The [Iroh experiment](../examples/iroh/README.md) pairs two guests for
  one TCP service. Sessions in the guest share that access.
- **Branch previews.** The [branch experiment](../examples/branch/README.md)
  gives a page on another origin HTTP access to one guest port. The guest
  stays offline, and that page cannot read Potty's storage.

## Failure review

- The protocol defines [file selections](../packages/protocol/src/files.ts),
  [bundles](../packages/protocol/src/bundle.ts) and single-script
  [patches](../packages/protocol/src/patch.ts). Each format is independent
  of React, IndexedDB, Node and model providers.
- The [verifier](../packages/session/src/verify.ts) accepts a fresh execution
  function. The [source CLI](case-cli.md) and [browser](filter.md) supply it
  using the same pinned image and read-only input policy. The original
  check runs again before the candidate. A [reducer](../packages/session/src/reduce.ts)
  can produce a separate diagnostic case. Verification always uses the
  chosen baseline.
- Project [revision history](specs/browser-workspaces.md) is optional.
  A reviewer can work entirely in memory. A proposed patch carries no
  terminal control, storage access, credentials or claimed success.
- [Job receipts](platform.md#recover-a-submitted-job) live in the standalone
  project manager's state directory. They record process outcomes.
  They have no dependency on the browser case formats or SSH targets.

## Terminal comparison and job inspection

[Dispatch](../examples/ratatui/README.md) is a standalone Rust program.
The [preview](../apps/workspace/src/preview.ts) launches two digest-pinned
ARM64 builds in separate offline guests. It measures each grid before
launch. Linked input mirrors keys and mouse events. Replay starts fresh
guests and waits for each app to show the selected job.
The internal [scenario runner](../packages/session/src/scenario.ts) waits
for newer visible frames. The [screen comparison](../packages/protocol/src/screen-diff.ts)
reports changed rows, dimensions, cursor and terminal modes. A screen
difference is evidence about the UI. Use the job exit status for the outcome.

The native [dashboard](../apps/tui/README.md) calls `potty jobs --json`
or `potty status UUID`. It reads results without attaching to a PTY,
reading transcripts or creating a second session manager.

## Optional services

| Service                                            | Boundary                                                                                                                                      |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| [Static assets](../services/preview/README.md)     | Serves the preview and both binaries. Linux runs in the tab.                                                                                  |
| [Private R2 exchange](../services/cases/README.md) | Stores canonical bundles by ID. Every token holder can create and retrieve known cases. Uploads include the selected bytes.                   |
| [Filter verifier](../services/verifier/README.md)  | Receives an approved filter bundle and optionally a patch. Each run uses a fresh container. Expected bytes and comparison stay in the Worker. |

Each service has its own configuration. Neither the gateway nor the
browser workspace uploads cases automatically. Keep Worker secrets out of
browser clients. The verifier uses a different image from browser Linux. Its
[trust and retry rules](../services/verifier/README.md#operator-setup)
differ from those of the [SSH target](targets.md).

## Browser guest boundary

Potty treats [Unkernel](https://github.com/pithings/unkernel) as the guest
kernel and emulation layer underneath the session API. Unkernel owns the
Wasm Linux kernel, CPU emulation (ARM64 in the pinned release, with native
`x86_64`/`i386` alongside `arm64` on upstream `main`), snapshots and
low-level guest devices. Potty runs `createKernel({ worker: false })` inside
its own dedicated Web Worker (`packages/session/src/worker.ts`) and retains
ownership of Ghostty VT state, isolated-origin preview boundaries
(`apps/workspace/src/branch-sw.ts`, `packages/session/src/app.ts`),
selected-file IndexedDB workspace revisions, the explicit vsock loopback
model bridge (`packages/session/src/bridge.ts`) and optional NetBird/Iroh
networking.

## Runnable reviews

[The review SDK](review-sdk.md) has three independent entry points for
the core workflow. A Node builder encodes a [versioned manifest and file
inventory](review-artifact.md). The browser environment owns the guest,
services and file edits. A display owns a frame or tab connected to a
request provider. The display has no handle to the guest or host shell.

[The workspace](../apps/review) consumes these public contracts. It owns
navigation, permission prompts and layout. The [publisher](review-ci.md)
can replace the project's build input without changing the client.
The client can open a local file without a publisher. Trusted deployment
metadata supplies runtime digests and disposable origins. Treat project
configuration, PR artifacts and service responses as untrusted throughout.
See [ownership and the threat model](specs/reviews.md).

Optional [service connections](review-composition.md) are leases tied to
the participating environments. [Linux graphics](graphics-sdk.md) uses
its own worker. Adding a display or installing the SDK starts no guest,
relay or network grant.

## `1.0.0-rc.x` workstreams

All active capabilities converge inside the single `1.0.0-rc.x` pre-release
track rather than separate 1.1–2.0 version milestones.

### Trustworthy terminal

Verify the existing PTY, engine and client paths under sustained output,
physical input and controller handoff. Record [acceptance evidence](platform.md#acceptance)
for each supported build, including isolated lifecycle and clean installation tests.

### Reproducible execution

Package a reviewed manifest and explicitly selected files. Record the
command arguments, working directory, runtime requirements and expected
failure. Verify file contents before launch. A fresh supported target must
run the bundle and fail again for the same reason.

### Persistent browser workspaces

Save and restore only the selected project files. Boot fresh processes against
the restored files. Fork a saved workspace and verify that edits in one
copy leave the other unchanged. Keep selected-file revisions separate from
whole-VM snapshots, which carry raw guest memory.

### Agent collaboration

Extend [approved agent input](agent-sessions.md) with isolated execution
on a workspace copy. Keep approval and takeover with the human. Review
the resulting changes and rerun checks independently on a fresh target.

### Terminal continuity

Build on [SSH forwarding](../packages/session/README.md#connect-a-separate-app-or-device).
Authenticate a second device, verify the remote manager and session identity,
then transfer control of the same running PTY. Keep the gateway private
on loopback and test revocation after handoff. The
[optional Iroh comparison](specs/terminal-continuity.md#optional-iroh-comparison)
keeps the same session owner and access rules. The guest networking
experiment remains separate.

### Distributed execution

Match a reviewed bundle's requirements to the declared capabilities of
local, browser and remote targets. Run only on explicitly compatible targets
with approved access. Report the target, inputs and result for each run.
Reject incompatible requests before starting a process.
