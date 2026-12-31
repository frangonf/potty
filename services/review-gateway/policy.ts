import { trustedOrigin } from '../reviews/store.ts'
import {
  publicSocket,
  meshAddress,
  type PublicTarget,
  type MeshTarget,
} from './upstream.ts'

export interface Rule {
  id: string
  service: string
  target: PublicTarget | MeshTarget | { kind: 'internet' }
  review: string
  users: string[]
  allowWrites: boolean
  path: string
  ttlSeconds: number
  maxActive: number
  maxCalls: number
  timeoutMs: number
  maxUpload: number
  maxDownload: number
}
type Policy = { version: 1; origin: string; services: Rule[] }

function keys(value: unknown, expected: string) {
  if (
    !value ||
    typeof value !== 'object' ||
    Object.keys(value).sort().join(' ') !== expected.split(' ').sort().join(' ')
  )
    throw Error('Unexpected gateway policy fields')
}
function limit(value: number, max: number) {
  return Number.isSafeInteger(value) && value >= 1 && value <= max
}
export function reviewer(name: unknown): name is string {
  return (
    typeof name === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9@_.-]{0,127}$/.test(name)
  )
}
function canonical(path: string) {
  return (
    typeof path === 'string' &&
    path.startsWith('/') &&
    path.length <= 2048 &&
    (path === '/' ||
      path
        .slice(1)
        .split('/')
        .every((part) => /^[a-zA-Z0-9_~-][a-zA-Z0-9_.~-]*$/.test(part)))
  )
}

export function within(path: string, prefix: string) {
  const [base, query, ...rest] = path.split('?')
  return (
    !!base &&
    canonical(base) &&
    !rest.length &&
    (query === undefined || /^[a-zA-Z0-9_+=.~&-]+$/.test(query)) &&
    (prefix === '/' || base === prefix || base.startsWith(prefix + '/'))
  )
}

export function validatePolicy(source: unknown): Policy {
  const policy = structuredClone(source) as Policy
  keys(policy, 'version origin services')
  trustedOrigin(policy.origin)
  if (
    policy.version !== 1 ||
    !Array.isArray(policy.services) ||
    policy.services.length > 128
  )
    throw Error('Invalid gateway policy')
  const names = new Set<string>()
  for (const rule of policy.services) {
    keys(
      rule,
      'id service target review users allowWrites path ttlSeconds maxActive maxCalls timeoutMs maxUpload maxDownload',
    )
    if (
      ![rule.id, rule.service].every(
        (n) => typeof n === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(n),
      ) ||
      names.has(rule.id) ||
      !canonical(rule.path) ||
      typeof rule.review !== 'string' ||
      !/^[a-f0-9]{64}$/.test(rule.review) ||
      !Array.isArray(rule.users) ||
      !rule.users.length ||
      rule.users.length > 256 ||
      !rule.users.every(reviewer) ||
      typeof rule.allowWrites !== 'boolean' ||
      !limit(rule.ttlSeconds, 3600) ||
      !limit(rule.maxCalls, 10000) ||
      !limit(rule.maxActive, 4) ||
      !limit(rule.timeoutMs, 60000) ||
      !limit(rule.maxUpload, 8 * 1024 * 1024) ||
      !limit(rule.maxDownload, 32 * 1024 * 1024)
    )
      throw Error('Invalid service policy')
    names.add(rule.id)
    const target = rule.target
    if (target.kind === 'internet') {
      keys(target, 'kind')
      if (
        rule.service !== 'egress' ||
        rule.allowWrites ||
        rule.path !== '/https' ||
        rule.ttlSeconds > 180 ||
        rule.maxActive > 2 ||
        rule.maxCalls > 64 ||
        rule.maxUpload !== 1 ||
        rule.maxDownload > 8 * 1024 * 1024 ||
        rule.timeoutMs > 15000
      )
        throw Error('Expected a bounded read-only internet policy')
      continue
    }
    if (
      rule.service === 'egress' &&
      (rule.allowWrites || target.kind !== 'https')
    )
      throw Error('Guest routes require a read-only public HTTPS target')
    if (target.kind === 'https') {
      keys(target, 'kind address hostname port')
      publicSocket(target)
    } else {
      keys(target, 'kind address port')
      if (
        target.kind !== 'netbird' ||
        !meshAddress(target.address) ||
        !limit(target.port, 65535)
      )
        throw Error('Expected a NetBird peer and port')
    }
  }
  return policy
}
