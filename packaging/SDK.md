# Potty browser SDK

Private ES modules for browser applications. Serve them with a JavaScript
MIME type. Use a container with a defined height. Supply a transport that
checks the peer identity and message order. The component never starts
a local process itself.

```js
import { mountTerminal, validateRequest, validateSnapshot } from './index.mjs'

export function showTerminal(container, channel) {
  const view = mountTerminal(container, (event) => {
    validateRequest(event)
    return channel.send(event)
  })
  const unsubscribe = channel.subscribe((message) => {
    if (message.type !== 'snapshot') return
    validateSnapshot(message.snapshot)
    view.render(message.snapshot)
  })
  view.resize()
  view.focus()
  return () => {
    unsubscribe()
    view.dispose()
    return channel.detach()
  }
}
```

For a custom element, import **element.mjs** once. The host can supply an
object with **open(options, receive)** that resolves to a channel with
**send(event)** and **detach()**. Dispatch ready, snapshot, notice, error
and exit messages to receive. Removing the element detaches its channel.

```js
import './element.mjs'

export async function embed(container, client, sessionId) {
  const pane = document.createElement('potty-terminal')
  pane.style.cssText = 'display:block;height:480px'
  container.append(pane)
  await pane.connect(client, { sessionId, observe: true })
  return pane
}
```

**projectClient(token)** is the transport for a page served by Potty's own
gateway. It expects relative paths and a capability held in memory. Unrelated
origins cannot use that gateway directly. Never place a session credential
in element attributes, logs, query strings or browser storage. Treat all
terminal text as untrusted. Do not insert it as HTML.
