// Operator-side plan only. No management credentials, command execution or
// network client. An administrator supplies effective policy observations.
import { validatePolicy } from './policy.ts'

export function provisionPlan(policy: unknown, id: string, expiresAt: number) {
  const entry = validatePolicy(policy).services.find((rule) => rule.id === id)
  const now = Date.now()
  if (
    !entry ||
    entry.target.kind !== 'netbird' ||
    !Number.isSafeInteger(expiresAt) ||
    expiresAt <= now ||
    expiresAt > now + 7 * 86_400_000
  )
    throw Error(
      'Expected one approved NetBird service and a bounded review lifetime',
    )
  return {
    review: entry.review,
    peerGroup: 'potty-' + entry.review.slice(0, 16) + '-' + entry.id,
    enrollment: { oneUse: true, ephemeral: true, removeKeyAfterJoin: true },
    rule: {
      address: entry.target.address,
      port: entry.target.port,
      protocol: 'tcp',
      bidirectional: false,
    },
    expiresAt,
    cleanup: ['revoke-grants', 'remove-rule', 'remove-peer', 'remove-group'],
  }
}

type Plan = ReturnType<typeof provisionPlan>
export function checkPlan(
  plan: Plan,
  effective: {
    enrollmentKeyActive: boolean
    peerGroup: string
    expiresAt: number
    destinations: Plan['rule'][]
  },
) {
  const { destinations, expiresAt } = effective
  const actual = destinations[0]
  if (
    effective.enrollmentKeyActive !== false ||
    effective.peerGroup !== plan.peerGroup ||
    !Number.isSafeInteger(expiresAt) ||
    expiresAt <= Date.now() ||
    expiresAt > plan.expiresAt ||
    destinations.length !== 1 ||
    !actual ||
    actual.protocol !== 'tcp' ||
    actual.bidirectional !== false ||
    actual.address !== plan.rule.address ||
    actual.port !== plan.rule.port ||
    Object.keys(actual).length !== 4
  )
    throw Error('Effective peer access does not match approved service')
  return true
}
