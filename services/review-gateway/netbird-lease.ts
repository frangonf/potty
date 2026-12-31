// Operator process only. Neither the review gateway nor a browser receives
// the NetBird management credential or either peer's identity.
import { hash, randomUUID } from 'node:crypto'
import { reviewMetadata } from '../../packages/protocol/src/review.ts'
import { trustedOrigin } from '../reviews/store.ts'
import { provisionPlan } from './provision.ts'
import { validatePolicy } from './policy.ts'
import { meshAddress } from './upstream.ts'

interface Selection {
  metadata: unknown
  serviceId: string
  managementOrigin: string
  gatewayPeer: string
  gatewayAddress: string
  destinationPeer: string
  expiresAt: number
}
interface Operator {
  /** Bind the secret to an independently configured HTTPS management origin. */
  managementOrigin: string
  approval: string
  token(): string
  /** Optional trusted management transport. Tests supply an in-memory implementation. */
  send?: (request: Request) => Promise<Response>
}
interface Controls extends Operator {
  /** Save to a durable, operator-only journal before any attempt to enable. */
  persist: (receipt: NetBirdReceipt) => Promise<void>
  /** Independently enforced deadline and an immediate local grant cutoff. */
  fence: {
    approval: string
    expiresAt: number
    signal: AbortSignal
    revoke(): void
  }
}
export interface NetBirdReceipt {
  readonly managementOrigin: string
  readonly policyId: string
  readonly approval: string
  readonly ruleDigest: string
  readonly expiresAt: number
  readonly cleanupApproval: string
}
type Result = 'removed' | 'manual-recovery'
export interface NetBirdLease {
  readonly signal: AbortSignal
  readonly closed: Promise<Result>
  close(): Promise<Result>
}
const digest = (data: unknown) => hash('sha256', JSON.stringify(data))
function check(ok: unknown): asserts ok {
  if (!ok) throw Error('NetBird lease validation failed')
}
function id(value: unknown) {
  check(typeof value === 'string' && /^[a-zA-Z0-9_-]{6,64}$/.test(value))
  return value
}
function record(input: unknown, keys?: string[]) {
  check(
    input &&
      typeof input === 'object' &&
      !Array.isArray(input) &&
      Object.getPrototypeOf(input) === Object.prototype,
  )
  if (keys) check(Object.keys(input).every((key) => keys.includes(key)))
  return input as Record<string, unknown>
}
function empty(value: unknown) {
  return value == null || (Array.isArray(value) && value.length === 0)
}
function name(approval: string) {
  return 'potty-review-' + approval.slice(0, 32)
}
function resource(peer: unknown) {
  return { type: 'peer', id: id(peer) }
}
function rule(
  approval: string,
  gateway: unknown,
  destination: unknown,
  port: string,
) {
  return {
    name: name(approval),
    action: 'accept',
    enabled: true,
    bidirectional: false,
    protocol: 'tcp',
    ports: [port],
    sourceResource: resource(gateway),
    destinationResource: resource(destination),
  }
}
function verifyPolicy(
  input: unknown,
  receipt: NetBirdReceipt,
  enabled?: boolean,
) {
  const item = record(input, [
    'id',
    'name',
    'enabled',
    'description',
    'source_posture_checks',
    'rules',
  ])
  check(
    item.id === receipt.policyId &&
      item.name === name(receipt.approval) &&
      item.description === receipt.approval &&
      typeof item.enabled === 'boolean' &&
      (enabled === undefined || item.enabled === enabled) &&
      empty(item.source_posture_checks) &&
      Array.isArray(item.rules) &&
      item.rules.length === 1,
  )
  const r = record(item.rules[0], [
    'id',
    'name',
    'description',
    'enabled',
    'action',
    'protocol',
    'bidirectional',
    'ports',
    'sources',
    'destinations',
    'sourceResource',
    'destinationResource',
    'port_ranges',
  ])
  check(
    r.name === item.name &&
      r.enabled === true &&
      r.action === 'accept' &&
      r.bidirectional === false &&
      r.protocol === 'tcp' &&
      empty(r.sources) &&
      empty(r.destinations) &&
      empty(r.port_ranges) &&
      Array.isArray(r.ports) &&
      r.ports.length === 1 &&
      typeof r.ports[0] === 'string',
  )
  const src = record(r.sourceResource, ['id', 'type']),
    dst = record(r.destinationResource, ['id', 'type'])
  check(
    src.type === 'peer' &&
      dst.type === 'peer' &&
      digest(rule(receipt.approval, src.id, dst.id, r.ports[0])) ===
        receipt.ruleDigest,
  )
}
function receiptDigest(data: Omit<NetBirdReceipt, 'cleanupApproval'>) {
  return digest([
    'remove',
    data.managementOrigin,
    data.policyId,
    data.approval,
    data.ruleDigest,
    data.expiresAt,
  ])
}

async function bounded<T>(signal: AbortSignal, task: () => Promise<T>) {
  signal.throwIfAborted()
  const expired = Promise.withResolvers<never>()
  const abort = () => expired.reject(Error('Cancelled'))
  signal.addEventListener('abort', abort, { once: true })
  try {
    return await Promise.race([task(), expired.promise])
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

function management(operator: Operator, origin: string, approval: string) {
  check(
    operator.approval === approval &&
      operator.managementOrigin === trustedOrigin(origin) &&
      typeof operator.token === 'function',
  )
  const token = operator.token.bind(operator)
  const send = operator.send ?? fetch
  return async (
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    signal?: AbortSignal,
    body?: object,
  ) => {
    const deadline = AbortSignal.timeout(6000)
    const stop = signal ? AbortSignal.any([signal, deadline]) : deadline
    return bounded(stop, async (): Promise<unknown> => {
      const secret = token()
      check(
        typeof secret === 'string' && /^[a-zA-Z0-9_.~-]{12,256}$/.test(secret),
      )
      const request = new Request(origin + '/api/' + path, {
        method,
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        referrer: '',
        signal: stop,
        headers: {
          Authorization: 'Token ' + secret,
          Accept: 'application/json',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      })
      const response = await send(request)
      const reader = response.body?.getReader()
      const cancel = () => {
        void reader?.cancel().catch(() => {})
      }
      stop.addEventListener('abort', cancel, { once: true })
      try {
        stop.throwIfAborted()
        check(
          !response.redirected &&
            (!response.url || response.url === request.url),
        )
        if (
          method === 'GET' &&
          path.startsWith('policies/') &&
          response.status === 404
        )
          return undefined
        check(response.ok)
        if (method === 'DELETE') return
        check(
          reader &&
            response.headers.get('content-type')?.split(';')[0] ===
              'application/json',
        )
        const bytes = new Uint8Array(512 * 1024)
        let size = 0
        while (true) {
          const part = await reader.read()
          stop.throwIfAborted()
          if (part.done) break
          check(
            part.value.length > 0 && part.value.length <= bytes.length - size,
          )
          bytes.set(part.value, size)
          size += part.value.length
        }
        return JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(
            bytes.subarray(0, size),
          ),
        )
      } finally {
        stop.removeEventListener('abort', cancel)
        cancel()
      }
    })
  }
}
type Client = ReturnType<typeof management>

async function remove(api: Client, receipt: NetBirdReceipt) {
  const path = 'policies/' + id(receipt.policyId)
  const observed = await api('GET', path)
  if (observed === undefined) return
  verifyPolicy(observed, receipt)
  await api('DELETE', path)
  check((await api('GET', path)) === undefined)
}

/** Check the protected journal before displaying a recovery challenge. */
export function netBirdReceipt(saved: unknown): NetBirdReceipt {
  const receipt = structuredClone(saved) as NetBirdReceipt
  record(receipt, [
    'managementOrigin',
    'policyId',
    'approval',
    'ruleDigest',
    'expiresAt',
    'cleanupApproval',
  ])
  trustedOrigin(receipt.managementOrigin)
  id(receipt.policyId)
  check(
    [receipt.approval, receipt.ruleDigest, receipt.cleanupApproval].every(
      (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value),
    ) &&
      receipt.cleanupApproval === receiptDigest(receipt) &&
      Number.isSafeInteger(receipt.expiresAt) &&
      receipt.expiresAt > 0,
  )
  return Object.freeze(receipt)
}

/** Recovery after a crash. Only accept a protected, previously saved receipt. */
export async function cleanupNetBirdLease(
  saved: NetBirdReceipt,
  operator: Operator,
) {
  try {
    const receipt = netBirdReceipt(saved)
    const api = management(
      operator,
      receipt.managementOrigin,
      receipt.cleanupApproval,
    )
    await remove(api, receipt)
  } catch {
    throw Error('NetBird cleanup requires operator review')
  }
}

/** Inert until the operator explicitly applies the exact plan. */
export function prepareNetBirdLease(policy: unknown, selection: Selection) {
  const {
    managementOrigin,
    serviceId,
    gatewayPeer,
    gatewayAddress,
    destinationPeer,
    expiresAt,
  } = selection
  const metadata = reviewMetadata(selection.metadata)
  const { review, rule: target } = provisionPlan(policy, serviceId, expiresAt)
  const { services, origin } = validatePolicy(policy)
  const service = services.find((item) => item.id === serviceId)!
  trustedOrigin(managementOrigin)
  check(
    metadata.visibility === 'private' &&
      review === digest(metadata) &&
      expiresAt <= metadata.expiresAt &&
      expiresAt <= Date.now() + service.ttlSeconds * 1000 &&
      meshAddress(gatewayAddress) &&
      gatewayAddress !== target.address &&
      id(gatewayPeer) !== id(destinationPeer),
  )
  const approval = digest([
    'apply',
    randomUUID(),
    origin,
    service,
    managementOrigin,
    gatewayAddress,
    gatewayPeer,
    destinationPeer,
    expiresAt,
  ])
  const plan = Object.freeze({
    approval,
    serviceId,
    managementOrigin,
    review,
    expiresAt,
    port: target.port,
  })
  const allowed = rule(
    approval,
    gatewayPeer,
    destinationPeer,
    String(target.port),
  )
  const settings = {
    name: name(approval),
    description: approval,
    rules: [allowed],
  }
  let used = false

  async function apply(controls: Controls): Promise<NetBirdLease> {
    const { fence, persist } = controls
    check(
      !used &&
        Date.now() < expiresAt &&
        fence.approval === approval &&
        fence.expiresAt === expiresAt &&
        fence.signal instanceof AbortSignal &&
        !fence.signal.aborted &&
        typeof fence.revoke === 'function' &&
        typeof persist === 'function',
    )
    const api = management(controls, managementOrigin, approval)
    used = true
    const cut = fence.revoke.bind(fence)
    const loss = fence.signal
    const life = new AbortController()
    const { signal } = life
    const done = Promise.withResolvers<Result>()
    const reserved = new Set([gatewayPeer, destinationPeer])
    let receipt: NetBirdReceipt | undefined
    let active = false,
      manual = false
    let monitor: ReturnType<typeof setTimeout> | undefined
    const timer = setTimeout(close, expiresAt - Date.now())
    loss.addEventListener('abort', close, { once: true })

    async function clean() {
      try {
        if (receipt) await remove(api, receipt)
      } catch {
        manual = true
      }
      done.resolve(manual ? 'manual-recovery' : 'removed')
    }
    function close() {
      if (!signal.aborted) {
        clearTimeout(timer)
        clearTimeout(monitor)
        loss.removeEventListener('abort', close)
        life.abort()
        try {
          cut()
        } catch {
          manual = true
        }
        if (active) void clean()
      }
      return done.promise
    }
    function valid() {
      signal.throwIfAborted()
      check(Date.now() < expiresAt)
    }

    async function inspect(enabled: boolean) {
      valid()
      const peers = await api('GET', 'peers', signal)
      check(Array.isArray(peers) && peers.length === 2)
      for (const [identity, ip] of [
        [gatewayPeer, gatewayAddress],
        [destinationPeer, target.address],
      ]) {
        const peer = record(peers.find((item) => item?.id === identity))
        check(
          peer.ip === ip &&
            peer.connected === true &&
            peer.login_expired === false &&
            peer.approval_required !== true,
        )
        if (peer.local_flags)
          check(record(peer.local_flags).disable_firewall !== true)
        const count = peer.accessible_peers_count
        check(
          count === (enabled ? 1 : 0) ||
            (enabled && identity === destinationPeer && count === 0),
        )
      }
      const policies = await api('GET', 'policies', signal)
      check(Array.isArray(policies))
      const ids = new Set<string>()
      let matched = 0
      for (const input of policies) {
        const policy = record(input)
        const key = id(policy.id)
        check(!ids.has(key))
        ids.add(key)
        if (!receipt) reserved.add(key)
        if (receipt && receipt.policyId === policy.id) {
          verifyPolicy(policy, receipt, enabled)
          matched++
        } else
          check(
            policy.enabled === false &&
              policy.name !== settings.name &&
              policy.description !== approval,
          )
      }
      check(matched === (receipt ? 1 : 0))
      valid()
    }
    function watch() {
      if (!signal.aborted && expiresAt - Date.now() > 30000)
        monitor = setTimeout(() => {
          void inspect(true).then(watch, close)
        }, 30000)
    }
    try {
      await inspect(false)
      valid()
      const remote = record(
        await api('POST', 'policies', signal, { ...settings, enabled: false }),
      )
      // Never use a peer identifier as a URL component. Reject any policy
      // ID already present before POST, even if the response carries our tag.
      const policyId = id(remote.id)
      check(!reserved.has(policyId))
      const candidate = {
        managementOrigin,
        policyId,
        approval,
        ruleDigest: digest(allowed),
        expiresAt,
      }
      receipt = Object.freeze({
        ...candidate,
        cleanupApproval: receiptDigest(candidate),
      })
      verifyPolicy(remote, receipt, false)
      await bounded(AbortSignal.any([signal, AbortSignal.timeout(6000)]), () =>
        persist(receipt!),
      )
      await inspect(false)
      valid()
      const enabled = await api('PUT', 'policies/' + receipt.policyId, signal, {
        ...settings,
        enabled: true,
      })
      verifyPolicy(enabled, receipt, true)
      await inspect(true)
      valid()
      active = true
      watch()
      return { signal, close, closed: done.promise }
    } catch {
      void close()
      await clean()
      throw Error(
        manual
          ? 'NetBird cleanup requires operator review'
          : 'NetBird lease unavailable. Check for an interrupted disabled reservation.',
      )
    }
  }
  return { plan, apply }
}
