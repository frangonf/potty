# Session limits

Reference for host sessions owned by the Node manager in `packages/sidecar`.
Browser guests use a separate worker and are not covered here. The source
files linked below are authoritative. Update this page when they change.

These limits bound memory and queues. They are not measured performance targets.

## Sessions and connections

| Item                                         | Limit                                     | Source                                        |
| -------------------------------------------- | ----------------------------------------- | --------------------------------------------- |
| Live sessions, including running jobs        | 4 by default, 1–8 for standalone projects | [wire](../packages/protocol/src/wire.ts)      |
| Live sessions in Obsidian or a guarded vault | 4, not configurable                       | [manager](../packages/sidecar/src/manager.ts) |
| Client connections, including viewers        | 8                                         | [manager](../packages/sidecar/src/manager.ts) |
| Controlling clients per session              | 1                                         | [manager](../packages/sidecar/src/manager.ts) |
| Client handshake and worker startup          | 5 seconds each                            | [manager](../packages/sidecar/src/manager.ts) |
| Idle persistent manager without its launcher | Closes after 30 seconds                   | [manager](../packages/sidecar/src/manager.ts) |

The full Unix socket path can be at most 107 bytes on Linux or 103 on macOS.
A long `$XDG_STATE_HOME` can exceed this and prevents the CLI from connecting.

Use [`potty limit`](cli.md#manage-the-project) to change the session limit.
An idle manager has no sessions and no connected clients.

## Terminal

| Item                  | Limit                                       | Source                                      |
| --------------------- | ------------------------------------------- | ------------------------------------------- |
| Dimensions            | 2–240 columns and 2–100 rows                | [wire](../packages/protocol/src/wire.ts)    |
| Scrollback setting    | 5,000 by default, 0–20,000 accepted         | [worker](../packages/sidecar/src/worker.ts) |
| Snapshot interval     | About 33 ms, or 16 ms while showing images  | [worker](../packages/sidecar/src/worker.ts) |
| Shell command history | Latest 16 commands                          | [wire](../packages/protocol/src/wire.ts)    |
| Session name          | 64 UTF-16 units, without control characters | [wire](../packages/protocol/src/wire.ts)    |

## Messages and queues

| Item                         | Limit                                           | Source                                        |
| ---------------------------- | ----------------------------------------------- | --------------------------------------------- |
| Request frame                | 64 KiB                                          | [wire](../packages/protocol/src/wire.ts)      |
| Input or paste text          | 16 KiB per request                              | [wire](../packages/protocol/src/wire.ts)      |
| Input queue to each worker   | 64 KiB                                          | [manager](../packages/sidecar/src/manager.ts) |
| Job arguments                | 128 items and 16 KiB encoded as JSON            | [wire](../packages/protocol/src/wire.ts)      |
| Worker display frame         | 8 MiB                                           | [wire](../packages/protocol/src/wire.ts)      |
| Client display frame         | 8 MiB plus 256 bytes                            | [wire](../packages/protocol/src/wire.ts)      |
| Pending client snapshot      | One. A newer full snapshot replaces it          | [output](../packages/sidecar/src/output.ts)   |
| Written client output        | One client frame plus 64 KiB, and image uploads | [output](../packages/sidecar/src/output.ts)   |
| Image upload                 | 24 MiB                                          | [images](../packages/protocol/src/images.ts)  |
| Captured job transcript      | 65,536 UTF-16 units                             | [wire](../packages/protocol/src/wire.ts)      |
| Retained worker error output | 4,096 UTF-16 units                              | [manager](../packages/sidecar/src/manager.ts) |

Replacing a pending snapshot never discards PTY bytes. Every byte reaches
the engine in order.

## When a limit is reached

- At the session limit, the manager refuses a new launch with `LIMIT`.
  Existing sessions keep running.
- Above the connection limit, the manager closes the new connection.
- An invalid or oversized request ends that client's connection. The
  session keeps running.
- An oversized worker frame stops that worker's session. The manager does
  not truncate the frame.
- A client whose queued output exceeds its bound is disconnected.

The [session manager prototype](history/session-prototype.md) records the
original limits from November 2026.
