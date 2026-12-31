import { realpathSync, statSync } from 'node:fs'
import { isAbsolute } from 'node:path'

// This prefix runs inside bwrap. The remote program has a second PTY.
// Never combine an SSH run with the host's private image exchange.
export function sshFixture(path: string | undefined) {
  if (path === undefined) return
  if (!isAbsolute(path) || !statSync(path).isFile())
    throw Error('Expected an absolute local SSH fixture path')
  const binary = realpathSync(path)
  const guest = '/opt/ssh-fixture'
  return {
    mount: ['--ro-bind', binary, guest],
    command: [guest],
  }
}
