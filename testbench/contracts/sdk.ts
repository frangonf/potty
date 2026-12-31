// Compile against packed public entry points only. Never executed.
import {
  agentSession,
  hostWorkspace,
  keyEvent,
  openTerminal,
  type TerminalView,
  type Workspace,
} from '@potty/session'
import {
  createGuest,
  createCommandShell,
  type CommandResult,
  runGuestRecipe,
  type GuestWorkspace,
  type WorkFile,
} from '@potty/session/guest'
import { copyGuestAssets } from '@potty/session/assets'
import { PottyPanel } from '@potty/react'
import { gateway } from '@potty/network'
import { createGateway, openaiResponses } from '@potty/network/server'
import { createNetbird } from '@potty/netbird'
import { netbirdBackend } from '@potty/unkernel-netbird'

const provider = { model: 'example', apiKey: 'example' }
const server = createGateway({
  origin: 'http://localhost',
  upstream: openaiResponses(provider),
})
const network = gateway({ token: server.network.token })
const endpoint: string = network.endpoint
const guest: GuestWorkspace = await createGuest({
  network: { kind: 'gateway', token: 'example' },
})
const preview = await createGuest({
  app: {
    url: '/app.tar.gz',
    sha256: 'example',
    argv: ['/usr/local/bin/node', 'server.mjs'],
    port: 3000,
  },
})
await preview.app?.serve(new MessageChannel().port1)
await preview.app?.reset()
// @ts-expect-error An app bundle needs a reviewed digest.
createGuest({ app: { url: '/app.tar.gz', argv: ['/bin/sh'], port: 3000 } })
const host = hostWorkspace(endpoint)
const project = await createGuest({ workFiles: [] })
const install: (destination: string) => Promise<void> = copyGuestAssets
await install('public/potty')
const shell = await createCommandShell({ initialSize: { cols: 80, rows: 24 } })
PottyPanel({ terminal: shell.terminal })
const off = shell.onCommand((event) => {
  if (event.type === 'started') event.id.slice()
  else {
    if (event.source === 'shell') {
      event.exitCode.toFixed()
      event.cwd.slice()
    }
    // @ts-expect-error Capture remains private to the submitter.
    event.output
  }
})
const report: CommandResult = await shell.run('cd /tmp\npwd', { capture: true })
if (report.source === 'shell') report.cwd.slice()
if (report.output.kind === 'text') report.output.text.slice()
off()
await shell.dispose()
// @ts-expect-error Only the session owns this attachment.
shell.terminal.detach()
// @ts-expect-error Shell creation cannot opt into a network.
createCommandShell({ internet: { hosts: ['test.invalid'] } })
// @ts-expect-error Capture can only be enabled explicitly.
shell.run('pwd', { capture: false })
const inputs: WorkFile[] = await project.readWorkFiles!(['input.txt'])
const sorted = await runGuestRecipe('sort', inputs)
sorted.stdout.slice()
// @ts-expect-error Guest recipes cannot select arbitrary executables.
runGuestRecipe('/bin/sh', inputs)
const workspaces: Workspace[] = [host, guest]
for (const workspace of workspaces) {
  const sessionId: string = await workspace.start({
    argv: ['/usr/bin/true'],
    capture: true,
  })
  const panel = { workspace, sessionId }
  const handle = await openTerminal(workspace, { sessionId })
  const terminal: TerminalView = handle
  const stop = terminal.subscribe((e) => {
    if (e.type === 'snapshot') {
      e.snapshot.cells.at(0)?.width
      e.snapshot.isAltScreen
    }
  })
  const key = keyEvent({ key: 'a', code: 'KeyA' })
  if (key) terminal.send(key)
  // @ts-expect-error A renderer can send input but cannot kill the session.
  terminal.send({ type: 'kill' })
  PottyPanel({ terminal })
  // @ts-expect-error A borrowed view and an owned attachment are exclusive.
  PottyPanel({ ...panel, terminal })
  stop()
  await handle.detach()
  const session = await agentSession(workspace, {
    sessionId,
    receive(event) {
      if (event.type === 'snapshot') event.snapshot.commands?.at(-1)?.outcome
    },
    approve: (request, signal) => !signal.aborted && request.text === 'pwd',
  })
  const agent = session.grant()
  await agent.command('pwd')
  // @ts-expect-error The agent handle cannot send raw actions.
  agent.send({ type: 'kill' })
  session.takeOver()
  await session.detach()
  PottyPanel({ ...panel, appearance: { palette: 'paper' } })
  // @ts-expect-error The panel owns its children.
  PottyPanel({ ...panel, children: 'text' })
  // @ts-expect-error Omit capture to disable it.
  workspace.start({ capture: false })
}
netbirdBackend(createNetbird({ assets: '/', setupKey: 'example' }))
// @ts-expect-error A default gateway endpoint still requires authentication.
createGuest({ network: { kind: 'gateway' } })
// @ts-expect-error The private fetch injection hook is outside the SDK.
openaiResponses(provider, fetch)
// @ts-expect-error Only a NetBird client can back the adapter.
netbirdBackend(guest)
// @ts-expect-error Listen ports must be numbers.
createNetbird({ assets: '/', setupKey: 'example', listenPorts: ['80'] })

const browserPeer = await createGuest({
  iroh: { mode: 'publish', port: 8080, relay: 'https://relay.test' },
})
const receiver = await createGuest({
  iroh: { mode: 'dial', port: 8080, relay: 'https://relay.test' },
})
await browserPeer.iroh!.pair(receiver.iroh!.id)
// @ts-expect-error Each guest can publish or dial, never both.
createGuest({ iroh: { mode: 'both', port: 8080, relay: 'https://relay.test' } })
