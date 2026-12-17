import type { Enrollment } from '../types.mjs'

import type { EnrollmentConfig } from './peer.ts'

// NetBird owns every socket. The Unkernel gateway owns 10.0.2.0/24.

export function addressKind(ip: unknown): 'private' | 'public' | false {
  if (typeof ip !== 'string') return false
  const parts = ip.split('.').map(Number)
  if (
    parts.length !== 4 ||
    parts.join('.') !== ip ||
    !parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)
  )
    return false
  const [a, b, c] = parts as [number, number, number, number]
  if (
    a === 0 ||
    a === 127 ||
    a >= 224 ||
    (a === 169 && b === 254) ||
    (a === 10 && b === 0 && c === 2)
  )
    return false
  if (
    (a === 100 && b >= 64 && b <= 127) ||
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  )
    return 'private'
  return 'public'
}

export function publicIP(ip: unknown) {
  return addressKind(ip) === 'public'
}

export function validName(name: string) {
  return (
    name.length <= 253 &&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z]{2,63}$/.test(name)
  )
}

export function publicName(name: string, local: string | undefined) {
  const suffix = local
    ?.toLowerCase()
    .replace(/\.$/, '')
    .split('.')
    .slice(1)
    .join('.')
  return (
    suffix &&
    validName(name) &&
    name.includes('.') &&
    ![
      suffix,
      'netbird.cloud',
      'local',
      'localhost',
      'internal',
      'home.arpa',
      'test',
      'invalid',
      'onion',
    ].some((zone) => name === zone || name.endsWith('.' + zone))
  )
}

export function allowedPorts(ports: number[]) {
  if (
    !Array.isArray(ports) ||
    ports.length > 8 ||
    new Set(ports).size !== ports.length ||
    !ports.every((p) => Number.isInteger(p) && p >= 1 && p <= 65535)
  )
    throw Error('Use up to eight distinct TCP ports')
  return [...ports]
}

export function enrollmentOptions(
  netbird: Enrollment | undefined,
  origin: string,
): EnrollmentConfig | undefined {
  let enrollment: EnrollmentConfig | undefined
  if (netbird !== undefined) {
    const page = new URL(origin)
    if (
      page.protocol !== 'https:' &&
      !(
        page.protocol === 'http:' &&
        ['127.0.0.1', 'localhost', '[::1]'].includes(page.hostname)
      )
    )
      throw Error('NetBird requires HTTPS or localhost')
    const { managementURL = 'https://api.netbird.io', setupKey } = netbird || {}
    const deviceLogin = netbird?.deviceLogin
    if (
      deviceLogin !== undefined &&
      (deviceLogin !== true || setupKey !== undefined)
    )
      throw Error('Choose a single NetBird login method')
    const identity = netbird?.identity
    if (
      identity !== undefined &&
      (typeof identity?.name !== 'string' ||
        !/^[a-zA-Z0-9_-]{1,64}$/.test(identity.name) ||
        typeof identity.passphrase !== 'string' ||
        identity.passphrase.length < 12 ||
        identity.passphrase.length > 1024)
    )
      throw Error('Use a peer label and a passphrase of at least 12 characters')
    if (
      (setupKey !== undefined || (!identity && !deviceLogin)) &&
      (typeof setupKey !== 'string' ||
        !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(setupKey))
    )
      throw Error('Use a NetBird setup key')
    if (
      typeof managementURL !== 'string' ||
      !/^https:\/\/[^/?#@\s\\]+\/?$/.test(managementURL)
    )
      throw Error('Use an HTTPS NetBird management origin')
    enrollment = {
      managementURL: new URL(managementURL).origin,
      ...(deviceLogin && { deviceLogin }),
      ...(setupKey && { setupKey: setupKey.toUpperCase() }),
      ...(identity && {
        identity: { name: identity.name, passphrase: identity.passphrase },
      }),
    }
    if (netbird.privateDNS !== undefined) {
      if (!Array.isArray(netbird.privateDNS) || netbird.privateDNS.length > 32)
        throw Error('Use up to 32 private DNS zones')
      const names = new Set()
      enrollment.privateDNS = netbird.privateDNS
        .map((rule) => {
          const suffix =
            typeof rule?.suffix === 'string' &&
            rule.suffix.toLowerCase().replace(/\.$/, '')
          if (
            !suffix ||
            suffix.length > 253 ||
            names.has(suffix) ||
            !validName(suffix) ||
            addressKind(rule.dns) !== 'private'
          )
            throw Error(
              'Use distinct DNS suffixes with a private IPv4 resolver',
            )
          names.add(suffix)
          return { suffix, dns: rule.dns }
        })
        .sort((a, b) => b.suffix.length - a.suffix.length)
    }
    if (netbird.exitNode !== undefined) {
      const dns = netbird.exitNode?.dns
      if (!publicIP(dns))
        throw Error(
          'Enter a public IPv4 DNS resolver for the NetBird exit node',
        )
      enrollment.exitNode = { dns }
    }
  }
  return enrollment
}
