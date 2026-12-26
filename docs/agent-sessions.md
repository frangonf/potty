# Share a terminal with an agent

Use the private `@potty/session` SDK to share one existing terminal with an
agent. The host app chooses a session in a [workspace](../packages/session/README.md)
and keeps the approval UI, terminal events and human controls. The SDK opens
one writable attachment. It does not start a shell, contact a model or send
any input on its own.

## Connect the host UI

Pass the ID of an existing session without another controller. If an app
already controls the session, await its detach first. A read-only attachment
cannot grant control.

```ts
import { agentSession } from '@potty/session'

const session = await agentSession(workspace, {
  sessionId,
  receive: renderTerminalEvent,
  approve: (request, signal) =>
    showApprovalDialog({
      sessionId: request.sessionId,
      text: request.text,
      submitWithEnter: request.type === 'command',
      signal,
    }),
})

// Connect these handlers to explicit user actions.
function giveControl() {
  const input = session.grant()
  connectAgent(input)
}

function takeControl() {
  session.takeOver()
}

async function disconnect() {
  await session.detach()
}
```

The example uses app-provided functions. Render the exact proposal as
plain text and show whether it includes Enter. Resolve the dialog with
`true` only after explicit approval. Close it when the signal aborts.
Rejecting a proposal sends nothing. An exception in the approval callback
rejects the request.

## Route input

- **Human control.** The session starts with `session.control === 'human'`.
  Route keyboard events and other terminal actions through `session.send(action)`.
- **Agent control.** Give the agent only the object returned by `grant()`.
  Its `text(value)` proposes literal input. Its `command(value)` proposes the
  same input with a carriage return appended. Each call needs fresh approval.
  Human sends return `false` until takeover. The agent has no management
  methods or access to the event stream through this handle.
- **Takeover.** `takeOver()` immediately returns control to the human,
  cancels a pending proposal and permanently revokes the previous handle.
  Give control back explicitly with a fresh `grant()`.
- **Closure.** Exit and error events set control to `'closed'`. Call
  `await session.detach()` before disposing the workspace to release control
  without terminating a running shell. Detach also cancels pending approval.

Input must be one nonempty line of at most 4096 UTF-8 bytes before Enter.
Control characters, line separators, bidirectional controls and unpaired
surrogates are rejected before approval. Only one proposal can be pending.
Overlapping, denied and revoked proposals resolve to `false` without queuing.
A `true` result means the attachment accepted input. Use terminal events for
output and session exit status.

Takeover cannot recall accepted bytes or stop a running command. Check for
partially typed text before handing over or submitting a line. Approval cannot
establish which program is reading the terminal. Even text without Enter can
trigger actions in an interactive program. Treat terminal output as untrusted
and potentially sensitive. Keep the workspace, approval callback and session
object in trusted app code.
