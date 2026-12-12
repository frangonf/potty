# @potty/session

Private ESM session client. Supply a provider with list and open methods.
The built-in project client uses the Potty gateway on the current origin.
Keep its private token in memory.

```js
import { sessions, projectClient } from '@potty/session'

const workspace = sessions(projectClient(token))
const id = await workspace.start()
const viewer = await workspace.watch(id, onEvent)
const controller = await workspace.attach(id, onEvent)
controller.send({ type: 'input', text: 'pwd\r' })
await controller.detach()
await viewer.detach()
await workspace.dispose()
```

Use `create(onEvent)` to start already attached. The stable session ID
is distinct from each temporary channel ID. Commands to rename or end a
session require control. A host workspace releases its connections when
disposed. A guest workspace can also own and stop its execution environment.
