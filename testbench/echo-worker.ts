// Deterministic substitute for the PTY worker in handoff-properties.test.ts.
// Echo a snapshot for each accepted action. Nothing is evaluated or executed.
import { createInterface } from 'node:readline'
import type { WorkerHello } from '../packages/sidecar/src/types.ts'
import type { TerminalInput } from '../packages/protocol/src/index.ts'

function send(message: object) {
  process.stdout.write(JSON.stringify(message) + '\n')
}

let watched = true
let cols = 0,
  rows = 0,
  text = ''
for await (const line of createInterface({ input: process.stdin })) {
  const event:
    | WorkerHello
    | TerminalInput
    | { type: 'watch'; attached: boolean }
    | { type: 'close' } = JSON.parse(line)
  if (event.type === 'hello') {
    send({
      type: 'ready',
      version: 1,
      pid: process.pid,
      shell: { mode: 'clean', source: 'clean', executable: '/synthetic' },
    })
  }
  if (event.type === 'close') {
    send({ type: 'exit', exitCode: 7 })
    break
  }
  // Watching controls animation scheduling only. It must not look like
  // a keystroke or publish an extra snapshot during a handoff.
  if (event.type === 'watch') {
    if (typeof event.attached !== 'boolean' || watched === event.attached)
      throw Error('Unexpected watcher transition')
    watched = event.attached
    continue
  }
  if (!watched && event.type === 'input')
    throw Error('Input without an attachment')
  if (event.type === 'hello' || event.type === 'resize') {
    cols = event.cols
    rows = event.rows
  } else if (event.type === 'input') text += event.text
  else throw Error('Unexpected worker action')
  send({
    type: 'snapshot',
    snapshot: {
      cols,
      rows,
      cursorRow: 0,
      cursorCol: 0,
      cursorVisible: true,
      isAltScreen: false,
      visibleLines: [{ row: 0, text }],
      cells: [],
    },
  })
}
