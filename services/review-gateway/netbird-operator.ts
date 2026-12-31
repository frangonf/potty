// Run on a trusted POSIX supervisor, outside the PR checkout. There is no
// default network credential, firewall implementation or executable config.
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import type { Readable } from 'node:stream'
import { readPrivate } from '../reviews/store.ts'
import {
  cleanupNetBirdLease,
  netBirdReceipt,
  prepareNetBirdLease,
  type NetBirdReceipt,
} from './netbird-lease.ts'
import { validatePolicy } from './policy.ts'

type Plan = ReturnType<typeof prepareNetBirdLease>['plan']
type Scope = Plan &
  Readonly<{
    gatewayPeer: string
    gatewayAddress: string
    destinationPeer: string
    destinationAddress: string
  }>
export interface NetBirdSupervisor {
  managementOrigin: string
  token(): string
  signal: AbortSignal
  /** Independently enforce the exact peer pair, port and absolute cutoff. */
  arm(
    scope: Scope,
    signal: AbortSignal,
  ): Promise<{
    approval: string
    expiresAt: number
    signal: AbortSignal
  }>
  /** Synchronously block this approval and revoke active gateway grants. Idempotent. */
  block(approval: string): undefined
  send?(request: Request): Promise<Response>
}
interface IO {
  args: string[]
  input: Readable
  write(event: Record<string, unknown>): void
}

function check(ok: unknown): asserts ok {
  if (!ok) throw Error('Refused')
}
function owned(directory: string) {
  const stat = lstatSync(directory)
  check(
    process.getuid &&
      stat.uid === process.getuid() &&
      stat.isDirectory() &&
      (stat.mode & 0o7777) === 0o700 &&
      realpathSync(directory) === directory,
  )
}
function read(path: string) {
  const fd = openSync(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  )
  try {
    const stat = fstatSync(fd)
    check(
      stat.uid === process.getuid!() &&
        stat.nlink === 1 &&
        stat.isFile() &&
        [0o400, 0o600].includes(stat.mode & 0o7777) &&
        stat.size <= 65536 &&
        stat.size > 0,
    )
    const bytes = Buffer.alloc(stat.size + 1)
    check(readSync(fd, bytes) === stat.size)
    return new TextDecoder('utf-8', { fatal: true }).decode(
      bytes.subarray(0, stat.size),
    )
  } finally {
    closeSync(fd)
  }
}
function sync(directory: string) {
  const fd = openSync(directory, constants.O_RDONLY | constants.O_DIRECTORY)
  try {
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}
function persist(directory: string, file: string, receipt: NetBirdReceipt) {
  // Partial writes from a crash block reuse. Enabling cannot start until
  // both the file and its directory entry are durable.
  const fd = openSync(file, 'wx', 0o600)
  try {
    writeFileSync(fd, JSON.stringify(receipt))
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  sync(directory)
  check(read(file) === JSON.stringify(receipt))
}

function prepare(directory: string) {
  const inventory = join(directory, 'inventory.json')
  const policyFile = join(directory, 'policy.json')
  const selection = read(inventory)
  const policyText = read(policyFile)
  const data = JSON.parse(selection)
  check(
    Object.keys(data).sort().join(' ') ===
      'destinationPeer expiresAt gatewayAddress gatewayPeer managementOrigin repository serviceId store version',
  )
  const {
    version,
    repository,
    store,
    serviceId,
    gatewayAddress,
    gatewayPeer,
    destinationPeer,
    managementOrigin,
    expiresAt,
  } = data
  const policy = validatePolicy(JSON.parse(policyText))
  const selected = policy.services[0]
  check(
    version === 1 &&
      selected &&
      policy.services.length === 1 &&
      selected.id === serviceId &&
      selected.target.kind === 'netbird' &&
      typeof store === 'string' &&
      realpathSync(store) === store,
  )
  const metadata = () =>
    readPrivate(store, repository, selected.review, 'json', Date.now())
  const draft = prepareNetBirdLease(policy, {
    metadata: JSON.parse(metadata().toString()),
    managementOrigin,
    gatewayAddress,
    gatewayPeer,
    destinationPeer,
    expiresAt,
    serviceId,
  })
  const scope: Scope = Object.freeze({
    ...draft.plan,
    gatewayAddress,
    gatewayPeer,
    destinationPeer,
    destinationAddress: selected.target.address,
  })
  function current() {
    owned(directory)
    check(
      Date.now() < expiresAt &&
        read(inventory) === selection &&
        read(policyFile) === policyText,
    )
    metadata()
  }
  return { draft, scope, current }
}

async function arm(
  supervisor: NetBirdSupervisor,
  scope: Scope,
  signal: AbortSignal,
) {
  const deadline = new AbortController()
  const stop = AbortSignal.any([signal, deadline.signal])
  stop.throwIfAborted()
  const timer = setTimeout(
    () => deadline.abort(),
    Math.min(6000, scope.expiresAt - Date.now()),
  )
  const expired = Promise.withResolvers<never>()
  const cancel = () => expired.reject(Error('Cancelled'))
  stop.addEventListener('abort', cancel, { once: true })
  try {
    const pending = supervisor.arm(scope, stop)
    try {
      return await Promise.race([pending, expired.promise])
    } catch {
      // The independent supervisor must honor cancellation itself. A late
      // success after shutdown must never reopen the old grant.
      void pending.then(() => supervisor.block(scope.approval)).catch(() => {})
      throw Error('Cannot arm')
    }
  } finally {
    clearTimeout(timer)
    stop.removeEventListener('abort', cancel)
  }
}

/** With no supervisor supplied the only available command is offline planning. */
export async function netBirdOperatorMain(
  supervisor?: NetBirdSupervisor,
  io: IO = {
    args: process.argv.slice(2),
    input: process.stdin,
    write: (event) => {
      process.stdout.write(JSON.stringify(event) + '\n')
    },
  },
): Promise<number> {
  const { input, write } = io
  const [action, directory, ...extra] = io.args
  const controller = new AbortController()
  const stop = () => controller.abort()
  const accepted = Promise.withResolvers<boolean>()
  let line = ''
  let confirmed = false
  let recovery = false
  let lock: string | undefined
  let watch: ReturnType<typeof setInterval> | undefined
  let deadline: ReturnType<typeof setTimeout> | undefined
  function command(bytes: Buffer) {
    if (confirmed || bytes.length + line.length > 128) return stop()
    line += bytes.toString('utf8')
    if (line.includes('\n')) {
      confirmed = true
      accepted.resolve(true)
    }
  }
  async function operate() {
    check(directory && !extra.length)
    owned(directory)
    if (action === 'plan') {
      const { review, serviceId, managementOrigin, port, expiresAt } =
        prepare(directory).draft.plan
      return {
        event: 'plan',
        review,
        serviceId,
        managementOrigin,
        port,
        expiresAt,
      }
    }
    check(
      (action === 'run' || action === 'cleanup') &&
        supervisor &&
        supervisor.signal instanceof AbortSignal &&
        typeof supervisor.block === 'function',
    )
    const signal = AbortSignal.any([controller.signal, supervisor.signal])
    signal.throwIfAborted()
    const file = join(directory, 'receipt.json')
    const guard = join(directory, 'operator.lock')
    closeSync(openSync(guard, 'wx', 0o600))
    lock = guard
    const receipt = lstatSync(file, { throwIfNoEntry: false })
      ? netBirdReceipt(JSON.parse(read(file)))
      : undefined
    check((action === 'cleanup') === !!receipt)
    const target = receipt ? undefined : prepare(directory)
    const prompt = receipt
      ? {
          managementOrigin: receipt.managementOrigin,
          expiresAt: receipt.expiresAt,
          approval: receipt.cleanupApproval,
        }
      : target!.draft.plan
    const { managementOrigin, approval } = prompt
    check(supervisor.managementOrigin === managementOrigin)
    const token = supervisor.token.bind(supervisor)
    const send = supervisor.send?.bind(supervisor) ?? fetch
    const auth = {
      managementOrigin,
      approval,
      token() {
        check(supervisor!.managementOrigin === managementOrigin)
        return token()
      },
      send(request: Request) {
        // A withdrawal during remote preflight must not permit activation.
        // Continue to allow cleanup after the local review disappears.
        if (request.method === 'POST' || request.method === 'PUT') {
          target!.current()
          signal.throwIfAborted()
        }
        return send(request)
      },
    }
    process.on('SIGINT', stop)
    process.on('SIGTERM', stop)
    process.on('SIGHUP', stop)
    input
      .on('data', command)
      .on('error', stop)
      .on('end', stop)
      .on('close', stop)
      .resume()
    signal.addEventListener('abort', () => accepted.resolve(false), {
      once: true,
    })
    deadline = setTimeout(stop, 60000)
    if (target)
      watch = setInterval(() => {
        try {
          target.current()
        } catch {
          stop()
        }
      }, 1000)
    write({ event: 'approve', action, ...prompt })
    check((await accepted.promise) && line === action + ' ' + approval + '\n')
    clearTimeout(deadline)
    signal.throwIfAborted()
    let saved = receipt
    if (receipt) {
      recovery = true
      check(supervisor.block(receipt.approval) === undefined)
      await cleanupNetBirdLease(receipt, auth)
    } else {
      const { draft, current, scope } = target!
      current()
      let blocked = false
      function block() {
        if (blocked) return
        blocked = true
        try {
          check(supervisor!.block(approval) === undefined)
        } catch {
          recovery = true
          throw Error('Cutoff requires operator review')
        }
      }
      try {
        const grant = await arm(supervisor, scope, signal)
        current()
        signal.throwIfAborted()
        const lease = await draft.apply({
          ...auth,
          fence: {
            approval: grant.approval,
            expiresAt: grant.expiresAt,
            signal: AbortSignal.any([signal, grant.signal]),
            revoke: block,
          },
          async persist(value) {
            recovery = true
            persist(directory, file, value)
            saved = value
          },
        })
        try {
          current()
          lease.signal.throwIfAborted()
          write({
            event: 'active',
            review: scope.review,
            expiresAt: scope.expiresAt,
          })
          await lease.closed
        } finally {
          check((await lease.close()) === 'removed')
        }
      } finally {
        block()
      }
    }
    check(saved && read(file) === JSON.stringify(saved))
    unlinkSync(file)
    sync(directory)
    return { event: 'removed' }
  }
  let outcome: Record<string, unknown>
  try {
    outcome = await operate()
  } catch {
    outcome = { event: recovery ? 'manual-recovery' : 'refused' }
  } finally {
    clearInterval(watch)
    clearTimeout(deadline)
    process.off('SIGINT', stop)
    process.off('SIGTERM', stop)
    process.off('SIGHUP', stop)
    input
      .off('data', command)
      .off('error', stop)
      .off('end', stop)
      .off('close', stop)
    if (lock) {
      input.pause()
      try {
        unlinkSync(lock)
      } catch {
        outcome = { event: 'manual-recovery' }
      }
    }
  }
  write(outcome)
  return outcome.event === 'manual-recovery'
    ? 2
    : outcome.event === 'refused'
      ? 1
      : 0
}

if (import.meta.main) process.exitCode = await netBirdOperatorMain()
