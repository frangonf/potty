# @potty/react

Private ESM component for React 18.2 or 19. Install the matching private
@potty/session archive alongside this archive. In the Potty checkout,
run `pnpm build:sdk` first.

```jsx
import { PottyPanel, useSessions } from '@potty/react'

export function Workspace({ workspace, sessionId }) {
  const { sessions } = useSessions(workspace)
  return (
    <>
      <p>{sessions.length} sessions</p>
      <PottyPanel
        workspace={workspace}
        sessionId={sessionId}
        style={{ height: 480 }}
      />
    </>
  )
}
```

Create the session in a user action with `await workspace.start()` and keep
its ID in application state. With these props, unmounting releases control.
The owner of the workspace decides when to dispose it. Use `observe` for
read-only views. The component uses a canvas and an accessible text surface.
Pass `onEvent` to receive lifecycle events and snapshots. Avoid putting
every frame in React state. Terminal content may contain secrets.

## Display an application

Use [`PottyPreview`](../../docs/react-preview.md) from
`@potty/react/preview` for an isolated HTTP view. It borrows a request
provider, which can be a running [review environment](../../docs/review-sdk.md).
Removing the component releases its view. The parent still owns the
provider. Try the [standalone example](../../examples/sdk-react-preview).

## Switch views on one attachment

In the action that opens a session, call
`const terminal = await openTerminal(workspace, { sessionId })` with
`openTerminal` from `@potty/session`. Keep this handle in the parent.
For a watcher, include `observe: true` when opening it.

```jsx
import { useLayoutEffect, useRef } from 'react'
import { PottyPanel } from '@potty/react'

export function SessionView({ terminal, custom, draw }) {
  const grid = useRef(null)
  useLayoutEffect(() => {
    if (!custom) return
    return terminal.subscribe((event) => draw(grid.current, event))
  }, [terminal, custom, draw])
  return custom ? <div ref={grid} /> : <PottyPanel terminal={terminal} />
}
```

Supply a stable `draw` callback for your own grid. Up to eight views can subscribe per handle. Each subscription receives
`ready`, the latest available snapshot and any final exit or error immediately.
Live notices are transient. Render cell text as text, preserve grid widths and
mask invisible cells. Raw `visibleLines` can include concealed characters.

Only the active view should send focus, resize and input. For keyboard
events, `keyEvent` from `@potty/session` returns a press or repeat action,
or `null` when the browser should handle the key. Send releases for accepted
keys, committed composition text as `input` and clipboard text as `paste`.
Respect `terminal.readOnly` and never retry a refused `terminal.send(action)`.

The panel borrows the handle. Pass `terminal` alone in place of
`workspace`, `sessionId` and `observe`. Unmounting removes the view's
subscription and canvas. The parent must `await terminal.detach()` when
leaving the session or changing control. Detach leaves the shell running.
