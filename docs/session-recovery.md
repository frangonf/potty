# Recover a project session

The manager owns the shell. A client can reconnect while that manager and
shell are still running. A replacement manager cannot restore a previous PTY,
working directory or foreground process from the journal.

## After a client disconnects

1. Run `potty info --json --project DIR` (or `potty list --json --project DIR`)
   with the original project directory, account and state location. Both
   commands look for an existing manager without starting one. `info` also
   reports the execution host, account and manager launch identity (`managerId`).
2. Match the session ID and manager launch identity. If another client still
   controls the shell, use `potty watch ID --project DIR --manager MANAGER_ID`
   or wait for that client to release it.
3. Run `potty attach ID --project DIR --manager MANAGER_ID` when the session is
   detached, or open a single-session browser gateway with
   `potty web --attach-only --project DIR --manager MANAGER_ID --session ID`.
   Use **Verify connection** to compare the account, host, project name,
   full manager identity and session ID with your trusted CLI. Verify the
   canonical directory on the host. The browser only shows its basename.
4. The attach-only page opens a session in watch mode, even if nobody
   controls it. Inspect the screen. Choose **Take control** and wait for the
   fresh screen before typing. Choose **Watch only** to drain pending input,
   release control and reconnect as a viewer. **Detach** leaves the session.
   A private link still authorizes control. Keep it private and stop the
   gateway to revoke it.

The last input before a disconnect may have reached the shell. Avoid
repeating a command until you know its outcome. Reopening the browser link
requires a new selection and another explicit takeover.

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

After `pnpm build:runtime`, run `node --test testbench/recovery.test.ts
testbench/attach-only.test.ts testbench/continuity.test.ts`.
These tests use synthetic foreground managers, private temporary state and
clean shells. They simulate connection loss, manager replacement, per-gateway
revocation and ten alternating two-client handoffs without starting a
replacement shell. `pnpm bench:handoff` exercises the browser controls and
the same access rules in two independent Chromium contexts.
App crashes, app restarts and persistent lifecycle checks
remain subject to [testing isolation](testing-safety.md).
