# Open a URL from a review terminal

Click or tap an underlined address in the terminal to open that guest
service in the adjacent preview. For keyboard access, use the matching
button below the terminal. In the terminal-only layout, choosing a link
reveals the preview. Printing a URL never opens it automatically.

When the terminal has focus, a ring appears around it. Press
**Ctrl+Shift+F2**, release the keys and press **Tab** to move to the
first available link button. Use **Enter** to activate it. To move back
from the shell toward the workbench tools and **Stop**, press
**Ctrl+Shift+F2** followed by **Shift+Tab**. If there are no links,
Tab moves to the next control in the workspace.

The shortcut releases one Tab. A second press of the shortcut, typing
another key or leaving the shell cancels it. Otherwise Tab still
completes commands, and Escape still goes to the guest.

For example, run either command in the Field notes review. The second
link requires Live edits mode.

```sh
printf '%s\n' 'http://localhost:3000/api/notes'
printf '%s\n' 'http://127.0.0.1:5173'
```

The review accepts explicit `localhost`, `127.0.0.1` and `[::1]`
addresses on ports declared by active services. Both HTTP and HTTPS
text identify a guest port. The SDK serves HTTP inside guest Linux.
The printed scheme cannot enable TLS or external network access.
The review passes the selected service name and local path through
`fetchGuest`, even when the regular application has a replacement
service connected. Vite's WebSocket also stays on the selected guest
service. The browser never navigates the workspace to the printed URL.

Only simple paths and queries are recognized. Encoded paths,
credentials, fragments, ambiguous paths and preview infrastructure
routes stay inert. Each token must fit on one row with a visible
boundary after it. The terminal cannot distinguish a wrapped address
from one ending at the last column. Widen the panel or print a shorter
link if needed. Concealed output, mouse-tracking applications and
alternate screens get no link actions. Dragging, modifiers, cancellation
or a screen update during a press cancel activation. The review shows
up to 64 clickable occurrences and eight distinct keyboard buttons.

## React hosts

`PottyPanel` accepts an optional `terminalLinks` array from the host.
Each entry uses zero-based coordinates and must match the exact
visible, single-width ASCII cells. The renderer draws an underline,
shows the title on hover and calls the supplied action on activation.
It has no default navigation behavior. A trusted host should validate
the destination and expose an equivalent keyboard action. Set
`allowTabExit` to offer the focus shortcut and hint. The option is off
by default, and changing it does not reconnect the terminal.

```tsx
import { PottyPanel, type TerminalLink } from '@potty/react'

const action: TerminalLink = {
  row: 0,
  col: 0,
  text: 'http://localhost:3000/api/notes',
  title: 'Preview the guest notes API',
  activate: () => selectGuestService('api', '/api/notes'),
}

return (
  <>
    <PottyPanel terminal={terminal} terminalLinks={[action]} allowTabExit />
    <button onClick={action.activate}>{action.title}</button>
  </>
)
```

The [review workbench](../apps/review/src/Workbench.tsx) derives actions
from visible terminal cells on each snapshot. Its [link rules](../apps/review/src/tools.ts)
interpret terminal output as untrusted text.

## Synthetic checks

With the SDK built and the pinned Nix images available, run

```sh
node --test testbench/review-terminal-links.test.ts
export POTTY_BRANCH_BASE=$(nix-build --no-out-link nix/branch.nix)
export POTTY_VITE_BASE=$(nix-build --no-out-link nix/review-vite.nix)
node testbench/review-terminal-links.ts
```

The browser check uses one temporary site under `.potty-dev/`. It
exercises a real guest shell, desktop pointer input, mobile touch
emulation and a live JSX edit after switching to Vite. It moves focus
from the shell to a link and back to the Stop dialog using the keyboard.
