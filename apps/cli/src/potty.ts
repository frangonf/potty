#!/usr/bin/env node
import { randomUUID } from 'node:crypto'
import { hostname, userInfo } from 'node:os'
import { parseArgs } from 'node:util'
import { join, resolve, basename, delimiter } from 'node:path'
import { realpathSync, statSync } from 'node:fs'
import host from '../../../packages/sidecar/src/host.ts'
import wire from '../../../packages/protocol/src/wire.ts'
import { interactive, safe } from './tty.ts'
import type { ShellProfile } from '../../../packages/protocol/src/index.ts'
import type { Overview } from '../../../packages/sidecar/src/types.ts'

type Task = {
  id: string
  name: string
  started: number
  ended?: number
  exitCode?: number
  signal?: number
}

const help =
  'Potty · Ghostty terminal workspace\n\n' +
  '  potty [directory]            Open a terminal here\n' +
  '  potty desktop                Open the Linux desktop window\n' +
  '  potty panes --help           Start an opt-in local terminal-browser workspace\n' +
  '  potty web                    Open a private local browser gateway\n' +
  '    [--port N] [--app-origin ORIGIN] [--allow-tasks]\n' +
  '    [--attach-only] [--manager ID] [--session ID]\n' +
  '  potty record NAME|ID --output FILE   Record visible screens until Ctrl+C\n' +
  '  potty replay FILE [--html FILE]      Replay locally or export an offline viewer\n' +
  '  potty review --help          Create, pack and inspect local .potty reviews\n' +
  '  potty connect --help         Pair a local frontend with a review service\n' +
  '  potty share --help           Offer one local HTTP service to a review\n' +
  '  potty target --help          Review and run a portable sort bundle locally or over SSH\n' +
  '  potty history                Show opt-in session metadata\n' +
  '  potty info [--json]          Show running manager identity and sessions\n' +
  '  potty serve [--session-limit N]   Foreground manager, optional --journal\n' +
  '  potty limit [N]              Read or set the running project limit (1–8)\n' +
  '  potty run [--capture] [--id UUID|auto] [--name TASK] -- CMD [ARGS]  Launch a background job\n' +
  '  potty status UUID            Read a durable job receipt as JSON\n' +
  '  potty result ID --json      Read one retained task transcript\n' +
  '  potty jobs [--json]          Running jobs and latest outcomes\n' +
  '  potty wait NAME|ID           Wait for a job and return its exit code\n' +
  '  potty ssh [user@]host        Start interactive OpenSSH\n' +
  '  potty new [--name NAME]      Start a detached session\n' +
  '  potty list [--json]          Show project sessions\n' +
  '  potty attach NAME|ID         Control a detached shell (ID with --manager)\n' +
  '  potty watch NAME|ID          Follow a session read-only (ID with --manager)\n' +
  '  potty kill NAME|ID --yes     End a detached session\n' +
  '  potty stop --yes             Stop the manager and all its sessions\n\n' +
  'Options: --project DIR, --clean, --shell /absolute/path, --obsidian\n' +
  'Ctrl+] detaches. Default shells load your startup files.'

function select<T extends { id: string; name: string }>(
  list: T[],
  query: string,
): T {
  const matches = list.filter((s) => s.id === query || s.name === query)
  const [match] = matches
  if (!match || matches.length !== 1)
    throw new Error(
      matches.length
        ? 'Ambiguous name. Use the session ID.'
        : 'Unknown session',
    )
  return match
}

function taskArgs(command: string[], root: string) {
  const [exe, ...args] = command
  if (!exe) throw new Error('Expected run -- command [args]')
  const paths = exe.includes('/')
    ? [resolve(root, exe)]
    : (process.env.PATH || '')
        .split(delimiter)
        .filter((d) => d.startsWith('/'))
        .map((d) => join(d, exe))
  const path = paths.find((p) =>
    statSync(p, { throwIfNoEntry: false })?.isFile(),
  )
  if (!path) throw new Error('Executable not found')
  const argv = [path, ...args]
  wire.validateArgv(argv)
  return argv
}

function jobs({ sessions, history }: Overview): Task[] {
  return [...sessions.filter((s) => s.task), ...history]
}
async function main() {
  const tokens = process.argv.slice(2)
  if (tokens[0] === 'review')
    return (await import('./review.ts')).reviewCommand(tokens.slice(1))
  if (tokens[0] === 'connect' || tokens[0] === 'share')
    return (await import('./connect.ts')).connectCommand(
      tokens[0],
      tokens.slice(1),
    )
  if (tokens[0] === 'target')
    return (await import('./targets.ts')).targetCommand(tokens.slice(1))
  if (tokens[0] === 'panes')
    return (await import('./panes.ts')).paneCommand(tokens.slice(1))
  const split = tokens.indexOf('--')
  const { values: v, positionals: args } = parseArgs({
    args: split < 0 ? tokens : tokens.slice(0, split),
    allowPositionals: true,
    options: {
      project: { type: 'string', short: 'p' },
      name: { type: 'string', short: 'n' },
      shell: { type: 'string' },
      output: { type: 'string' },
      html: { type: 'string' },
      journal: { type: 'boolean' },
      capture: { type: 'boolean' },
      id: { type: 'string' },
      clean: { type: 'boolean' },
      json: { type: 'boolean' },
      yes: { type: 'boolean' },
      obsidian: { type: 'boolean' },
      port: { type: 'string' },
      'session-limit': { type: 'string' },
      'app-origin': { type: 'string' },
      'allow-tasks': { type: 'boolean' },
      'attach-only': { type: 'boolean' },
      manager: { type: 'string' },
      session: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean' },
    },
  })
  if (v.help) return console.log(help)
  if (v.version) return console.log('1.0.0-rc.1')
  if (v.project === '') throw new Error('Expected a non-empty project path')
  let [cmd = 'shell'] = args,
    project = v.project ?? process.cwd()
  // Commands that take a target are checked below before they use it.
  const target = args[1] as string
  if (
    ![
      'shell',
      'run',
      'jobs',
      'status',
      'result',
      'record',
      'replay',
      'history',
      'info',
      'wait',
      'ssh',
      'desktop',
      'web',
      'serve',
      'limit',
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
    (cmd !== 'limit' &&
      [
        'attach',
        'watch',
        'kill',
        'ssh',
        'wait',
        'record',
        'replay',
        'result',
        'status',
      ].includes(cmd) !==
        (target !== undefined))
  )
    throw new Error('Unexpected or missing argument. Run potty --help.')
  if (v['session-limit'] !== undefined && cmd !== 'serve')
    throw Error('--session-limit requires serve')
  if (cmd === 'limit' && v.obsidian)
    throw Error('Expected a standalone project')
  const rawLimit = cmd === 'limit' ? target : v['session-limit']
  let sessionLimit
  if (rawLimit !== undefined) {
    sessionLimit = /^[1-9][0-9]*$/.test(rawLimit) ? Number(rawLimit) : NaN
    wire.validateSessionLimit(sessionLimit)
  }
  const receiptId = v.id === 'auto' ? randomUUID() : v.id
  if (receiptId !== undefined) {
    if (cmd !== 'run') throw Error('--id requires run')
    wire.validateReceiptId(receiptId)
  }
  if (cmd === 'status') {
    if (v.obsidian) throw Error('Job receipts require a standalone project')
    wire.validateReceiptId(target)
  }
  if (cmd === 'result') {
    if (!v.json || v.obsidian)
      throw Error('Use result ID --json on a standalone project')
    wire.validateRequest({ type: 'transcript', sessionId: target })
  }

  let webOptions:
    | {
        port: number
        appOrigin?: string
        allowTasks?: boolean
        attachOnly?: boolean
        sessionId?: string
      }
    | undefined
  if (v['attach-only'] && cmd !== 'web')
    throw Error('--attach-only requires web')
  if (v.session !== undefined && cmd !== 'web')
    throw Error('--session requires web')
  if (
    v.manager !== undefined &&
    !['web', 'attach', 'watch', 'info'].includes(cmd)
  )
    throw Error('--manager requires web, attach, watch or info')
  if (v.session !== undefined)
    wire.validateRequest({ type: 'attach', sessionId: v.session })
  if (v.manager !== undefined && ['attach', 'watch'].includes(cmd))
    wire.validateRequest({ type: 'attach', sessionId: target })
  const recoveryWeb =
    cmd === 'web' &&
    (!!v['attach-only'] || v.session !== undefined || v.manager !== undefined)
  if (
    v.port !== undefined ||
    v['app-origin'] !== undefined ||
    v['allow-tasks'] ||
    recoveryWeb
  ) {
    if (cmd !== 'web') throw Error('Gateway options require web')
    if (v.port !== undefined && !/^[1-9][0-9]{0,4}$/.test(v.port))
      throw Error('Invalid port')
    if (v.obsidian && v['allow-tasks'])
      throw Error('Vault managers do not support tasks')
    webOptions = {
      port: Number(v.port || 0),
      appOrigin: v['app-origin'],
      allowTasks: v['allow-tasks'],
      attachOnly: recoveryWeb,
      sessionId: v.session,
    }
    const { validateGateway } = await import('../../web/src/server.ts')
    validateGateway(webOptions)
  }
  if (v.capture && cmd !== 'run') throw Error('--capture requires run')
  if (v.journal && cmd !== 'serve') throw new Error('--journal requires serve')
  if ((cmd === 'record') !== !!v.output)
    throw new Error('Use record NAME --output FILE')
  if (v.html && cmd !== 'replay') throw new Error('--html requires replay')
  if (cmd === 'replay') {
    const { readRecording, replay, htmlReplay } = await import('./replay.ts')
    const frames = readRecording(target)
    return v.html ? htmlReplay(frames, v.html) : await replay(frames)
  }
  if (['kill', 'stop'].includes(cmd) && !v.yes)
    throw new Error('Ending sessions requires --yes')
  if (v.name !== undefined) {
    if (!['new', 'run'].includes(cmd))
      throw new Error('--name requires new or run')
    wire.validateRequest({ type: 'rename', name: v.name })
  }
  if (v.shell === '') throw new Error('Expected a non-empty shell path')
  if (v.shell && v.clean) throw new Error('Choose --clean or --shell')
  const root = realpathSync(resolve(project))
  if ((split !== -1) !== (cmd === 'run'))
    throw new Error('Use run -- command [args]')
  if (
    cmd === 'ssh' &&
    (!/^(?:[a-zA-Z0-9_][a-zA-Z0-9_.-]*@)?[a-zA-Z0-9_][a-zA-Z0-9_.:-]*$/.test(
      target,
    ) ||
      v.clean)
  )
    throw new Error('Expected a valid OpenSSH destination in user mode')
  if (['ssh', 'run'].includes(cmd) && (v.obsidian || v.shell))
    throw new Error('Tasks require a standalone project and no shell override')
  const argv =
    cmd === 'run'
      ? taskArgs(tokens.slice(split + 1), root)
      : cmd === 'ssh'
        ? ['/usr/bin/ssh', '--', target]
        : undefined
  const scope = v.obsidian ? join(root, '.obsidian/plugins/potty') : undefined
  if (scope && cmd === 'serve')
    throw new Error('Start the Obsidian manager from its plugin')
  const binding = host.projectBinding(root, { scope })
  if (cmd === 'status') {
    const { readReceipt } =
      await import('../../../packages/sidecar/src/receipts.ts')
    let receipt = readReceipt(binding.directory, target)
    if (receipt.state === 'unknown') {
      // Only a live manager can confirm that the task is still running.
      // Never create a manager or infer completion from an absent session.
      const current = host.connectProject(binding, {
        existingOnly: true,
        cleanOnly: v.clean,
      })
      if (current) {
        try {
          const sessions = await current.list()
          if (
            sessions.some((s) => s.id === receipt.sessionId && s.task && s.pid)
          )
            receipt.state = 'running'
          else receipt = readReceipt(binding.directory, target)
        } finally {
          await current.close()
        }
      }
    }
    return console.log(JSON.stringify(receipt))
  }
  if (cmd === 'history') {
    const { readHistory } =
      await import('../../../packages/sidecar/src/journal.ts')
    const items = readHistory(binding.directory)
    if (v.json) return console.log(JSON.stringify(items))
    for (const entry of items)
      console.log(
        new Date(entry.started).toISOString() +
          '  ' +
          safe(entry.name) +
          '  ' +
          (!entry.ended
            ? 'no recorded exit'
            : entry.signal
              ? 'signal ' + entry.signal
              : 'exit ' + entry.exitCode),
      )
    return
  }
  const create =
    ['run', 'ssh', 'desktop', 'serve', 'new', 'shell'].includes(cmd) ||
    (cmd === 'web' && !recoveryWeb)
  const manager = host.connectProject(binding, {
    cleanOnly: v.clean,
    tasks: !scope,
    journal: v.journal,
    sessionLimit: cmd === 'serve' ? sessionLimit : undefined,
    persistent: ['run', 'ssh', 'new', 'shell', 'desktop'].includes(cmd),
    existingOnly: !!scope || !create,
    runId: v.manager,
  })
  if (!manager) {
    if (cmd === 'list' || cmd === 'jobs')
      return console.log(v.json ? '[]' : 'No running sessions.')
    throw new Error('No running manager for this project')
  }

  const profile: ShellProfile =
    v.clean || manager.cleanOnly
      ? { mode: 'clean' }
      : { mode: 'user', ...(v.shell ? { executable: v.shell } : {}) }
  try {
    if (v.shell && manager.cleanOnly)
      throw new Error('A clean-only manager cannot use a shell override')
    if (cmd === 'limit') {
      const limit =
        sessionLimit === undefined
          ? (await manager.overview()).sessionLimit
          : await manager.setSessionLimit(sessionLimit)
      return console.log(limit)
    }
    const info = await manager.overview()
    const sessions = info.sessions
    if (cmd === 'info') {
      const identity = {
        host: safe(hostname()),
        account: safe(userInfo().username),
        project: root,
        managerId: manager.runId,
        pid: manager.pid,
        cleanOnly: manager.cleanOnly,
        sessionLimit: info.sessionLimit,
        sessions,
      }
      if (v.json) return console.log(JSON.stringify(identity))
      console.log(
        'Host ' +
          identity.host +
          ' · account ' +
          identity.account +
          ' · manager ' +
          identity.managerId +
          ' (pid ' +
          identity.pid +
          ')',
      )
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
    if (cmd === 'result') {
      if (!info.history.some((job) => job.id === target))
        throw Error('No retained job with that ID')
      const transcript = await manager.transcript(target)
      return console.log(JSON.stringify({ id: target, transcript }))
    }
    if (cmd === 'jobs') {
      const items = jobs(info)
      if (v.json) return console.log(JSON.stringify(items))
      for (const row of items)
        console.log(
          row.id +
            '  ' +
            (row.ended
              ? row.signal
                ? 'signal ' + row.signal
                : 'exit ' + row.exitCode
              : 'running') +
            '  ' +
            safe(row.name),
        )
      return
    }
    if (cmd === 'wait') {
      let job = select(jobs(info), target)
      while (!job.ended) {
        await new Promise((resolve) => setTimeout(resolve, 300))
        job = select(jobs(await manager.overview()), job.id)
      }
      process.exitCode = job.signal ? 128 + job.signal : job.exitCode
      return
    }
    if (cmd === 'ssh') {
      if (manager.cleanOnly) throw new Error('SSH requires a user manager')
      return await interactive(manager, undefined, profile, {
        argv,
        name: 'SSH ' + target.slice(0, 58),
      })
    }
    if (cmd === 'web' || cmd === 'desktop') {
      if (
        cmd === 'web' &&
        webOptions?.sessionId &&
        !sessions.some((s) => s.id === webOptions.sessionId)
      )
        throw new Error('Unknown session')
      const { serveWeb } = await import('../../web/src/server.ts')
      const gateway = await serveWeb(manager, { root, profile, ...webOptions })
      if (cmd === 'desktop') {
        try {
          const { launchWindow } = await import('../../desktop/src/launch.ts')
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
    if (cmd === 'new' || cmd === 'run') {
      if (receiptId) console.error('Job receipt ' + receiptId)
      const s = await manager.open(() => {}, undefined, profile, {
        receiptId,
        argv,
        capture: v.capture || undefined,
        name:
          v.name || (argv?.[0] ? basename(argv[0]).slice(0, 64) : undefined),
      })
      await s.detach()
      return console.log(s.id)
    }
    const session =
      v.manager !== undefined && ['attach', 'watch'].includes(cmd)
        ? sessions.find((s) => s.id === target)
        : select(sessions, target)
    if (!session) throw new Error('Unknown session')
    if (cmd === 'record') {
      const { record } = await import('./replay.ts')
      console.error(
        'Recording visible output. It may contain secrets. Ctrl+C stops the recording.',
      )
      return await record(manager, session.id, v.output as string)
    }
    if (cmd === 'attach' || cmd === 'watch')
      return await interactive(manager, session.id, profile, {
        observe: cmd === 'watch',
        waitForSnapshot: cmd === 'attach',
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
