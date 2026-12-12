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
its ID in application state. Unmounting releases control. The owner of the
workspace decides when to dispose it. Use the boolean `observe` prop for
read-only views. The component uses a canvas and an accessible text surface.
Pass `onEvent` to receive lifecycle events and snapshots. Avoid putting
every frame in React state. Terminal content may contain secrets.
