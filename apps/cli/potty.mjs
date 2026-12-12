#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { join, resolve } from 'node:path'
import { realpathSync, statSync } from 'node:fs'
import host from '../../packages/sidecar/host.cjs'
import wire from '../../packages/protocol/wire.cjs'
import { interactive, safe } from './tty.mjs'

const help =
  'Potty · Ghostty terminal workspace\n\n' +
  '  potty [directory]            Open a terminal here\n' +
  '  potty desktop                Open the Linux desktop window\n' +
  '  potty web                    Open a private local browser gateway\n' +
  '  potty serve                  Start the foreground project manager\n' +
  '  potty new [--name NAME]      Start a detached session\n' +
  '  potty list [--json]          Show project sessions\n' +
  '  potty attach NAME|ID         Control a detached shell\n' +
  '  potty watch NAME|ID          Follow a session read-only\n' +
  '  potty kill NAME|ID --yes     End a detached session\n' +
  '  potty stop --yes             Stop the manager and all its sessions\n\n' +
  'Options: --project DIR, --clean, --shell /absolute/path, --obsidian\n' +
  'Ctrl+] detaches. Default shells load your startup files.'
function select(list, query) {
  const matches = list.filter((s) => s.id === query || s.name === query)
  if (matches.length !== 1)
    throw new Error(
      matches.length
        ? 'Ambiguous name. Use the session ID.'
        : 'Unknown session',
    )
  return matches[0]
}
async function main() {
  const { values: v, positionals: args } = parseArgs({
    allowPositionals: true,
    options: {
      project: { type: 'string', short: 'p' },
      name: { type: 'string', short: 'n' },
      shell: { type: 'string' },
      clean: { type: 'boolean' },
      json: { type: 'boolean' },
      yes: { type: 'boolean' },
      obsidian: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean' },
    },
  })
  if (v.help) return console.log(help)
  if (v.version) return console.log('1.0.0-rc.1')
  let [cmd = 'shell', target] = args,
    project = v.project || process.cwd()
  if (
    ![
      'shell',
      'desktop',
      'web',
      'serve',
      'new',
      'list',
      'attach',
      'watch',
      'kill',
      'stop',
    ].includes(cmd)
  ) {
    if (v.project || !statSync(cmd, { throwIfNoEntry: false })?.isDirectory())
      throw new Error('Unknown command. Run potty --help.')
    project = cmd
    cmd = 'shell'
  }
  if (
    args.length > 2 ||
    ['attach', 'watch', 'kill'].includes(cmd) !== (target !== undefined)
  )
    throw new Error('Unexpected or missing argument. Run potty --help.')
  if (['kill', 'stop'].includes(cmd) && !v.yes)
    throw new Error('Ending sessions requires --yes')
  if (v.name !== undefined) {
    if (cmd !== 'new') throw new Error('--name requires new')
    wire.validateRequest({ type: 'rename', name: v.name })
  }
  if (v.shell && v.clean) throw new Error('Choose --clean or --shell')
  const root = realpathSync(resolve(project))
  const scope = v.obsidian ? join(root, '.obsidian/plugins/potty') : undefined
  if (scope && cmd === 'serve')
    throw new Error('Start the Obsidian manager from its plugin')
  const binding = host.projectBinding(root, { scope })
  const create = ['desktop', 'web', 'serve', 'new', 'shell'].includes(cmd)
  const manager = host.connectProject(binding, {
    cleanOnly: v.clean,
    persistent: ['new', 'shell', 'desktop'].includes(cmd),
    existingOnly: !!scope || !create,
  })
  if (!manager) {
    if (cmd === 'list')
      return console.log(v.json ? '[]' : 'No running sessions.')
    throw new Error('No running manager for this project')
  }
  const profile =
    v.clean || manager.cleanOnly
      ? { mode: 'clean' }
      : { mode: 'user', ...(v.shell ? { executable: v.shell } : {}) }
  try {
    const sessions = await manager.list()
    if (cmd === 'web' || cmd === 'desktop') {
      const { serveWeb } = await import('../web/server.mjs')
      const gateway = await serveWeb(manager, { root, profile })
      if (cmd === 'desktop') {
        try {
          const { launchWindow } = await import('../desktop/launch.mjs')
          await launchWindow(gateway.url)
        } finally {
          await gateway.close()
        }
        return
      }
      console.log(
        'Private local terminal link. Anyone with this link can control your shells.\n' +
          gateway.url,
      )
      try {
        await new Promise((resolve) => {
          process.once('SIGINT', resolve)
          process.once('SIGTERM', resolve)
          if (manager.owned) void manager.closed.then(resolve)
        })
      } finally {
        await gateway.close()
      }
      return
    }
    if (cmd === 'serve') {
      if (!manager.owned)
        throw new Error('A manager already serves this project')
      console.log('Serving ' + safe(root) + ' · ' + manager.pid)
      const close = () => void manager.close()
      process.once('SIGINT', close)
      process.once('SIGTERM', close)
      await manager.closed
      return
    }
    if (cmd === 'list') {
      if (v.json) return console.log(JSON.stringify(sessions))
      for (const s of sessions)
        console.log(
          s.id +
            '  ' +
            (s.attached ? 'active  ' : 'detached') +
            '  ' +
            safe(s.name),
        )
      return
    }
    if (cmd === 'stop') return await manager.stop()
    if (cmd === 'shell') return await interactive(manager, undefined, profile)
    if (cmd === 'new') {
      const s = await manager.open(() => {}, undefined, profile)
      if (v.name) s.send({ type: 'rename', name: v.name })
      await s.detach()
      return console.log(s.id)
    }
    const session = select(sessions, target)
    if (cmd === 'attach' || cmd === 'watch')
      return await interactive(manager, session.id, profile, {
        observe: cmd === 'watch',
      })
    const connection = await manager.open(() => {}, session.id)
    connection.send({ type: 'kill' })
    await connection.closed
  } finally {
    await manager.close()
  }
}
main().catch((error) => {
  console.error('potty · ' + safe(error.message))
  process.exitCode = 1
})
