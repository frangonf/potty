# Terminal continuity

Proposed for 1.4 in the [roadmap](../../ROADMAP.md).

A developer leaves a shell on a remote machine and resumes that same shell
from another device. The remote project manager, PTY and Ghostty worker must
stay alive throughout the handoff.

## User workflow

1. On device A, select a running remote session. Keep the remote manager
   independent of either gateway, as in the [platform guide](../platform.md).
2. On device B, authenticate separately to the same SSH account. Open a
   fresh [loopback forward](../../packages/session/README.md#connect-a-separate-app-or-device)
   and select the session by ID. Show the execution host, project and
   current controller state before accepting input.
3. Watch while A controls the shell. After A detaches, explicitly request
   control on B. Wait for a fresh full snapshot before enabling input.
4. If the connection drops, mark the view disconnected and discard queued
   input. Recheck identity and control on reconnect. Warn that the last
   input may already have reached the shell. Never replay it automatically.

## Ownership and limits

Extend [session recovery](../session-recovery.md) with an attach-only path
in the CLI and gateway. Bind each attachment to the verified SSH host,
account, project, manager launch identity and session ID. Refuse a changed
manager or missing session. Never start a replacement shell during recovery.
The sidecar enforces one controller. The client in `apps/web` resets its
row update base on each connection. Observers cannot type or resize.

Use one private gateway per device. Keep both ends on loopback and retain
Host, Origin and token checks. Keep gateway credentials in memory and out
of logs and handoff data. Closing a tunnel leaves the gateway credential
valid. Stop that gateway to revoke it. Limit this experiment to one trusted
account. Browser guest migration and recovery after host loss are out of scope.

## Experiment and decision

Start with two isolated clients and a synthetic foreground manager. Then
repeat over SSH on two approved test devices. Alternate control ten times
while a shell counter advances. Drop a connection during input and try a
stale attachment after replacing the test manager. Stop one gateway and
confirm its link can no longer reach the shell while the other client
still works. Compare time and manual steps against the existing tunnel.
Follow the [test isolation rules](../testing-safety.md).

Advance only if all ten transfers preserve the session and shell state,
each new view begins with a full frame, observer writes and resizes have
zero effect, and no input repeats. Block release on stale access, duplicate
controllers or any public listener.
