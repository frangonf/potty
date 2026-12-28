# Recover a project session

The manager owns the shell. A client can reconnect while that manager and
shell are still running. A replacement manager cannot restore a previous PTY,
working directory or foreground process from the journal.

## After a client disconnects

1. Run `potty list --json --project DIR` with the original project directory,
   account and state location. This command looks for an existing manager.
2. Match the session ID. If another client still controls the shell, use
   `potty watch ID --project DIR` or wait for that client to release it.
3. Run `potty attach ID --project DIR` when the session is detached. Check the
   restored screen before typing. The last input before a disconnect may have
   reached the shell. Avoid repeating a command until you know its outcome.

For an existing standard Obsidian manager, add `--obsidian` and use the exact
vault path. Project and vault managers have separate session lists.

## When discovery fails

| Result                                       | Next step                                                                                                                                                        |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sidecar changed                              | Discard the old handle and list sessions again. A new manager has its own launch identity even at the same socket path.                                          |
| Incompatible sidecar                         | Use the matching build to reconnect and save work before upgrading.                                                                                              |
| Stale, malformed, unsafe or unknown endpoint | Leave the socket and descriptor untouched. Verify the account, project and state directory. A failed connection alone cannot establish that the manager is gone. |

Never signal a PID from `ipc/manager.json`. The process may have changed.
Potty does not delete discovered endpoints or retry a stop against a replacement.
An empty list can also mean there is no manager. Starting another shell creates
new work and cannot recover a missing session.

## Automated coverage

After `pnpm build:runtime`, run `node --test testbench/recovery.test.ts`.
These tests use synthetic foreground managers, private temporary state and
clean shells. They simulate connection loss and check a normal manager
replacement. App crashes, app restarts and persistent lifecycle checks remain
subject to [testing isolation](testing-safety.md).
