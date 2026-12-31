// Synthetic terminal-browser command for the private GTK smoke build only.
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { call, request } from './pane-fixture.ts'

const cwd = process.cwd()
const socket = process.env.TERMINAL_BROWSER_TERMINAL_SOCKET
const args = process.argv.slice(2)
const command = [join(cwd, 'terminal-browser'), 'open', '--split-dir=right']
if (args[0] === '--split') {
  assert.deepEqual(args, ['--split', 'right'])
  const rpc = (method, params) => call(socket, request(method, params, cwd))
  const { methods } = await rpc('hello', { protocol: 1 })
  assert.ok(methods.includes('split') && !methods.includes('sendText'))
  const { pane: from } = await rpc('getCurrentPane', { tty: null, cwd })
  await rpc('split', {
    from,
    direction: 'right',
    size: null,
    tty: null,
    command,
  })
  writeFileSync('pane.socket', socket)
} else {
  assert.deepEqual(args, command.slice(1))
  process.stdout.write(
    '\x1b_Ga=T,q=2,i=1,C=1,f=32,s=1,v=1,c=32,r=16;/wD//w==\x1b\\',
  )
  process.stdin.on('data', (data) => {
    if (data.toString().trim() === 'close') process.exit(0)
  })
}
