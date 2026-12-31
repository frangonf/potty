# Terminal continuity

Proposed for the `1.0.0-rc.x` terminal continuity workstream in the [roadmap](../../ROADMAP.md).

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

Start with two isolated clients and a synthetic foreground manager. After
`pnpm build:runtime`, `node --test testbench/continuity.test.ts` runs that
synthetic baseline with two attach-only loopback gateways (`--attach-only`,
`--manager`, `--session`), ten alternating control transfers, observer
write/resize rejection, mid-input drop without replay, manager replacement
refusal and per-gateway revocation.

Run `pnpm bench:handoff` for the [browser controls](../session-recovery.md).
Two isolated Chromium contexts use desktop and phone viewport widths.
The check stalls a first frame, races two requests for control and verifies
that a failed session list disables takeover until the next successful poll.
A gateway refusal stays visible when polling confirms the shell is still free.
It checks each initial frame, transfers the same shell ten times, drops a
reply with a second key queued, reconnects and revokes one gateway. After
the last release it asks the original shell for the exact key count and
sequence. Run `node testbench/handoff-smoke.ts --duplicate-last-key` after
the build as a negative control. It should fail with `Unexpected key count`.

Run `pnpm bench:handoff --coverage` for the additional ordinary browser
controls and a Chromium coverage report. The same check runs during
`pnpm bench:clients`. It reconnects to a renamed clean shell, checks its
PID and a shell variable, tests session limits and confirmation dialogs,
and checks the status of both a successful job and a failed job.
The PTY confirms the exact bytes after a drag selection, in-memory
copy and paste and synthetic composition events. Physical input methods
and the system clipboard still need separate testing.

The report counts non-whitespace UTF-16 positions in the five JavaScript
modules served by the terminal. It combines V8 block ranges across both
watching clients and the ordinary browser. Nested blocks override their
parents on each page. The counters exclude host-side execution, so parts
of the frame module used only by the server stay uncovered. Keep the
[Node coverage report](../testing.md) separate. Run without coverage for
timings.

Timing starts at session selection for the first screen and at
**Watch only** for a handoff. It ends on the new full screen. This measures
automated interaction on loopback. Keep the two-device comparison separate.

Next, repeat the procedure over SSH on two approved test devices: alternate
control ten times while a shell counter advances, drop a connection during
input, try a stale attachment after replacing the test manager, and stop one
gateway to confirm its link can no longer reach the shell while the other
client still works. Compare time and manual steps against the existing tunnel
and record the result in [#151](https://github.com/frangonf/potty/issues/151).
Follow the [test isolation rules](../testing-safety.md).

Advance only if all ten transfers preserve the session and shell state,
each new view begins with a full frame, observer writes and resizes have
zero effect, and no input repeats. Block release on stale access, duplicate
controllers or any public listener.

## Optional Iroh comparison

Can a developer resume one running host shell from a second approved
device without manually setting up an SSH forward? First record the SSH
result in [#151](https://github.com/frangonf/potty/issues/151). Try Iroh
only if an approved device cannot use the tunnel or a developer has to
repeat manual forwarding work. Keep the terminal continuity acceptance criteria unchanged.

The [guest demo](../../examples/iroh/README.md) connects two browser
guests to transfer a file. It grants no access to host sessions. For this
comparison, run an opt-in native Iroh endpoint beside the host manager.
Use a standalone browser client with Iroh in WASM. Configure both peers
to use one explicit relay and disable discovery. Keep the manager socket
and gateway token on the host. The web gateway stays on loopback.

### Session protocol

Carry framed session messages directly over an authenticated bidirectional
Iroh stream per attachment. Native and browser clients use the same
bounded, newline-delimited JSON framing as the [sidecar protocol at `wire.VERSION`](../../packages/protocol/src/wire.ts).
The host accepts only the operations allowed by the grant. Keep HTTP
forwarding and unrestricted sidecar requests out of this protocol.

On every attachment, including reconnects, discard both ends' previous
row state. Send the session ID, a fresh attachment ID and a full screen.
Use [incremental row updates](../../apps/web/src/frames.ts) only against a
screen acknowledged on this attachment. Send a full screen on mismatch.

### One session per grant

1. On the host, select a running session and verify the second device's
   endpoint ID over a trusted channel. Approve observation for that peer
   only. The client also verifies the host endpoint. Pairing alone grants
   no terminal access. Start with an ephemeral browser identity. Reloading
   the page requires fresh approval. Reconnecting with the same identity
   still requires a valid grant.
2. Bind the grant to the peer, host account, project, manager launch and
   session ID. Set an expiry. Reuse the [session API](../../packages/session/README.md)
   for watching, attaching and detaching. Enforce the grant on the host.
   Exclude other sessions, shell creation, task launch and transcript APIs.
3. Start with a read-only screen. Require separate host approval for
   control, which permits running commands as the host account. Apply
   the same single-controller and reconnect rules as SSH.
4. On expiry or revocation, disconnect the peer immediately and deny
   reconnection.
   Reject a changed peer, replaced manager or missing session. Leave the
   original client's access intact.

### Evidence to keep or drop Iroh

Run the ten handoffs and failure cases above on the same fixtures.
Record setup steps, time to first screen, time to control and actual
relay use. Check these failures explicitly.

- Reload the tab. Verify a new key and require fresh host approval.
  Expire a grant without reloading and deny the same peer ID. Also
  reject a revoked peer and requests for a different session.
- Start with the configured relay unreachable. Monitor both peers at
  startup and after a drop. Require zero attempts to use another relay
  or public discovery service.
- Cut the relay during input. Show disconnection, discard queued input
  and verify zero automatic replay after reconnect. Require a fresh full
  screen before accepting input and reject the previous attachment ID.

Require all access and recovery checks to pass. Keep Iroh only if it
enables the blocked handoff or reduces manual steps. Record the decision
separately from #151.

A native host paired with a stock browser still uses a relay. A separate
native-to-native test can measure direct UDP and relay fallback if the
test plan explicitly allows peer UDP sockets. Keep that test outside
the SSH acceptance run. Neither test requires a general UDP proxy.
