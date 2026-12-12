# Session manager prototype

> Historical evidence and procedures. See the [1.0 candidate](1.0-acceptance.md) for the current engine, packaging, session lifetime and open checks.

## Status (2026-11-12)

The current source includes a session manager for the guarded diagnostic and normal `potty` plugin.
Automated session tests run without Obsidian. These are headless tests.
This is not a production terminal. The production TypeScript entry points remain empty.

On November 12, the manager and shell profiles were deployed to both plugins in the approved synthetic vault.
See the [deployment history](obsidian-local-dev.md#shell-profiles-deployment-2026-11-12).
Earlier November 6 interactive evidence applies to the pipe-based version, not this manager.
Enabling the new plugin and verifying font rendering do not establish live reconnect acceptance.
The [Phase 1 handoff](phase-1-testing.md) records the standalone package checks and remaining acceptance work.

The plugin retains the pinned native engine.
A separate [WASM probe](testbench.md#sidecar-wasm-experiment) exercises the same worker loop.

## Process ownership

One plugin instance starts one manager when its first terminal opens.
The manager uses a Unix socket under the guarded fixture's `ipc/` directory,
or in the normal plugin's private outside-vault state directory.
Each session uses the existing `session.mjs` child worker.
Each worker owns one shell PTY and one Ghostty engine.
These workers are child processes, not worker threads.

This structure uses the tested engine integration.
It also adds one Node process for each session.
Measure this cost before you select the production process structure.

## Shell selection

The guarded worker explicitly uses [clean shell mode](shell-policy.md).
It keeps fixed Bash, test-owned environment directories, and startup-file restrictions.
The normal plugin defaults to the account shell and permits an explicit executable override.
Its settings also offer clean mode; changes apply to new sessions, not reattachments.
The guarded session protocol rejects user profiles. Live shell-profile acceptance remains open.

## Session lifetime

- Pane closure detaches the client connection. It does not stop the shell.
- Pane reopening attaches the client to the same session ID and shell PID.
- If the shell has exited, pane reopening starts a new session.
- A lost client socket detaches the client. A new connection can list and attach to the session.
- After attachment, the manager sends a full snapshot. It then sends full updates in sequence.
- Only one client can control a session. A second attach request fails without disruption to the owner.
- Plugin unload closes the manager's stdin pipe. The manager then stops its workers and closes its clients.
- The server removes its socket during normal closure.
- The manager stays available until plugin unload, even if its last shell exits.

This prototype does not keep sessions after plugin unload or app quit.
It has no detached service, idle timer, or process recovery.
The Obsidian view keeps one session ID in plugin memory.
There is no session-selection UI or manager discovery between Obsidian windows.

A second manager refuses to start if its socket path exists.
It does not remove that path or restart its possible owner.

## Prototype protocol

`packages/protocol/wire.cjs` contains framing and validation helpers.
These helpers use no Node or host APIs.
They are not the production TypeScript wire contract.

Messages use UTF-8 JSON. Each line contains one object.
A client must first send this handshake:

```json
{
  "type": "hello",
  "version": 3,
  "vault": "/canonical/vault",
  "runId": "run-..."
}
```

The manager checks the exact vault path, run identity, and protocol version.
The guarded diagnostic also checks the synthetic fixture marker.
It accepts session requests only after these checks pass.
It replies with `ready { version: 3 }`.
The worker's private version-1 pipe handshake stays inside the manager.

Version 3 adds an optional shell `profile` to `spawn` and a `shell` field to session results.
A profile contains only `mode` (`user` or `clean`) and, in user mode, an absolute `executable`.
Socket clients cannot supply environment variables or startup arguments.
The host passes the launch policy and user environment to the manager over its private stdin pipe.
The guarded diagnostic rejects user profiles.

| Request                          | Result                                                              |
| -------------------------------- | ------------------------------------------------------------------- |
| `spawn { cols, rows, profile? }` | `attached { sessionId, pid, shell }`, then full snapshots           |
| `list`                           | `sessions { sessions: [{ id, pid, cols, rows, attached, shell }] }` |
| `attach { sessionId }`           | `attached`, then the latest full snapshot and updates               |
| `detach`                         | `detached { sessionId }`; the shell stays active                    |
| `input { text }`                 | The worker receives validated basic input                           |
| `resize { cols, rows }`          | The worker changes the PTY and engine dimensions                    |
| `kill`                           | The session stops; `exit` follows worker closure                    |

Each snapshot has a `sessionId`, an increasing `sequence`, and the display data.
Sequence gaps are permitted. A newer full display snapshot can replace an older queued snapshot.
This replacement does not discard PTY bytes.
Display snapshots are not engine checkpoints. They cannot restore a running program after process failure.

Invalid requests close only their client connection.
Error codes include `INCOMPATIBLE`, `WRONG_FIXTURE`, `NO_SESSION`, `BUSY`, `LIMIT`, `INVALID_REQUEST`, and `SPAWN_FAILED`.
`SPAWN_FAILED` reports a shell that could not start. The manager does not try another shell.
An incompatible client does not cause a manager restart.

## Prototype limits

These limits protect the prototype. They are not measured product acceptance targets.

| Item                       | Limit                                           |
| -------------------------- | ----------------------------------------------- |
| Sessions                   | 4                                               |
| Client connections         | 8                                               |
| Connection handshake       | 5 seconds                                       |
| Request frame              | 64 KiB of UTF-8 data                            |
| Input text                 | 16 KiB per request                              |
| Input queue to each worker | 64 KiB                                          |
| Terminal dimensions        | 2–240 columns and 2–100 rows                    |
| Scrollback                 | Disabled                                        |
| Worker display frame       | 8 MiB                                           |
| Client display frame       | 8 MiB plus 256 bytes for the envelope           |
| Pending client snapshot    | One; a newer full snapshot replaces it          |
| Written client output      | One client frame plus 64 KiB of control traffic |
| Stderr tail                | 4 KiB                                           |

The styled 240×100 regression exceeded the earlier 4 MiB frame limit. The new
bound covers that grid, including a separate client envelope allowance.
On natural shell exit the worker can enqueue one final dirty frame behind the
in-flight frame, followed by the PTY exit status. It allows three seconds to drain.
A nonzero worker exit or missing PTY result indicates worker failure.

An oversized worker frame stops that worker with an error.
The manager does not truncate the frame.
A control-message flood disconnects only that client.
OS socket buffers are separate from these application queue limits.

The worker sends display snapshots at intervals of at least approximately 33 ms.
Every PTY byte still reaches the engine in sequence.
The manager does not record terminal screen content in a log.

## Socket protection

The socket directory must be a real directory with mode `0700`.
The current user must own it.
The socket has mode `0600`.
The host checks the socket type and owner before connection.

The manager refuses an existing socket path, including a stale path.
Before manual removal, stop its known owner and verify that the process has exited.
Remove files only inside the verified test fixture.

The OS can refuse long Unix socket paths.
There is no fallback to a public socket or network listener.
This prototype does not support Windows.

Fixture checks prevent accidental targeting. They do not confine a shell's filesystem access.
They do not protect against malicious filesystem changes by the same user.
The runtime, native dependencies, and portable bundle are trusted inputs.
Refer to [testing safety](testing-safety.md).

## Known runtime observation

During repeated output tests, macOS Bash sometimes printed a child `setpgid` diagnostic: `Operation not permitted`.
The captured screen still contained all 1,200 expected output characters.
The diagnostic shared a row with some of those characters.
The test now counts characters across all rows, instead of counting only rows that contain no other text.

The cause of the job-control diagnostic remains unknown.
This change does not establish full job-control compatibility.
Investigate this behavior before terminal-compatibility acceptance.

## Automated verification

The earlier manager iteration's verification on 2026-11-12 passed on macOS arm64 with Node 26.13.0.
For the earlier 96-test suite and standalone package verification, see the [Phase 1 handoff](phase-1-testing.md#rebuild-and-checks).
That earlier full suite passed 64 tests. The fresh core testbench passed 36 native/protocol/shell tests.
The formatting, TypeScript, and tool-version checks also passed.
After the character-counter correction, 15 consecutive slow-client test runs passed.
Core test reports are in `.potty-dev/run-vPUqjT/reports/`.
These ignored artifacts are local evidence, not release files.

Run these commands in the Nix environment:

```sh
devenv tasks run potty:check
devenv test
devenv tasks run potty:bench
```

Tests use a real PTY to verify the same PID and environment after reattachment.
They also verify full display updates, slow-client behavior, and independent client responses.
Other tests verify session limits, socket permissions, invalid requests, UTF-8 framing, and shutdown behavior.

A controlled writable stream verifies the pending-snapshot limit.
It also verifies that the final pending snapshot precedes the session exit message.
This test separates application queues from OS socket buffers.
Host tests use a real manager and socket, but substitute a small fake for the native worker.
Separate native probes use the real PTY and Ghostty engine.

A DOM/canvas fake verifies input messages, resize messages, drawing calls, accessible text, and observer cleanup.
It does not verify actual pixels or a physical keyboard.

## Live acceptance

Headless tests do not establish live acceptance.
The [local development guide](obsidian-local-dev.md) records the earlier host and interactive results.

| Check                       | Status and pass criterion                                                                                                                    |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Physical keyboard and focus | Installed client: native Electron click, text, Backspace, and Enter passed. Physical keyboard and shortcuts: pending.                        |
| Visual rendering            | Pending. Check ASCII, `café 界`, bold green cells, cursor position, line wrapping, and clipping at the actual display scale.                 |
| UI resize                   | The earlier transport-driven test passed. Current source: pending. Drag the pane boundary. Compare `stty size` with the snapshot dimensions. |
| Pane close/reopen           | Headless test passed. Live test: pending in the approved synthetic vault. Verify the same shell PID and variable after reattachment.         |
| Plugin unload               | Headless cleanup passed. Current live test: pending. Confirm that the recorded owned PIDs disappear.                                         |
| Obsidian restart/crash      | Deferred. Use an approved isolated guest or test machine. This prototype does not keep sessions after unload.                                |

Do not automatically update the installed plugins or open Obsidian during packaging.
Do not automatically run persistent-session lifecycle tests in the installed app.
Follow the approval limits in [testing safety](testing-safety.md).
Never use the active vault as a fallback.

## Engine release policy

Keep `@coder/libghostty-vt-node` at `0.1.0-beta.7`.
Keep `@lydell/node-pty` at `1.2.0-beta.18`.
Review the [December 12 engine decision](decisions.md#runtime-and-engine).
Compare the native baseline with official 1.1.0 WASM in a sidecar experiment.
Keep live PTY parsing outside the Obsidian renderer. Check API coverage, native
prebuilds, lifecycle, provenance and performance before any production change.
