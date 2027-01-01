// Optional, operator-owned public HTTPS adapter. No host lookup, search
// suffix, proxy environment, credential, port selection or redirect.
import { Resolver } from 'node:dns/promises'
import { BlockList, isIPv4 } from 'node:net'
import { validName } from '../../packages/netbird/src/options.ts'
import { within } from './policy.ts'
import { publicTarget, type PublicTarget } from './upstream.ts'

export type InternetLookup = (
  server: string,
  name: string,
  signal: AbortSignal,
) => Promise<string[]>
type HTTPS = (target: PublicTarget, request: Request) => Promise<Response>

const resolve: InternetLookup = async (server, name, signal) => {
  signal.throwIfAborted()
  const resolver = new Resolver({ timeout: 2000, tries: 1 })
  resolver.setServers([server])
  const stop = () => resolver.cancel()
  signal.addEventListener('abort', stop, { once: true })
  try {
    return await resolver.resolve4(name)
  } finally {
    signal.removeEventListener('abort', stop)
  }
}

function strings(items: unknown): items is string[] {
  return (
    Array.isArray(items) &&
    items.length <= 256 &&
    [...items].every((item) => typeof item === 'string') &&
    new Set(items).size === items.length
  )
}

function network(blocked: BlockList, cidr: string) {
  const [ip, bits, ...rest] = cidr.split('/')
  const width = Number(bits)
  if (
    !ip ||
    !isIPv4(ip) ||
    !Number.isInteger(width) ||
    String(width) !== bits ||
    width < 0 ||
    width > 32 ||
    rest.length
  )
    throw Error('Expected IPv4 CIDR exclusions')
  const value = ip.split('.').reduce((n, part) => n * 256 + Number(part), 0)
  if (value % 2 ** (32 - width) !== 0) throw Error('Expected a network address')
  blocked.addSubnet(ip, width, 'ipv4')
}

// Called once at startup with the operator profile. Never read a resolver
// or network policy from an offer, a project manifest or a reviewed file.
export function prepareInternet(
  input: unknown,
  origin: string,
  lookup: InternetLookup = resolve,
) {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    Object.keys(input).sort().join(' ') !==
      'excludeDomains excludeNetworks resolver'
  )
    throw Error('Expected internet policy')
  const { resolver, excludeNetworks, excludeDomains } = input as Record<
    string,
    unknown
  >
  if (
    typeof resolver !== 'string' ||
    !publicTarget(resolver) ||
    !strings(excludeNetworks) ||
    !strings(excludeDomains) ||
    !excludeDomains.every(validName)
  )
    throw Error('Invalid internet profile')
  const server = resolver
  const blocked = new BlockList()
  for (const cidr of excludeNetworks) network(blocked, cidr)
  if (blocked.check(resolver))
    throw Error('Resolver conflicts with an excluded network')
  blocked.addAddress(resolver)
  const zones = [
    new URL(origin).hostname,
    ...excludeDomains,
    'arpa',
    'home',
    'internal',
    'corp',
    'lan',
    'local',
    'localhost',
    'localdomain',
    'onion',
    'invalid',
    'test',
    'example',
    'example.com',
    'example.net',
    'example.org',
    'alt',
    'netbird.cloud',
  ]
  const deny = () => Error('Public HTTPS destination unavailable')

  // New mapping per grant. Failed lookups consume a name as well, but the
  // next request can ask again. Never switch to another address after a
  // connection fails or DNS changes, and never reconsider a rejected answer.
  return (send: HTTPS) => {
    const names = new Set<string>()
    const addresses = new Map<string, Promise<string>>()
    async function pin(name: string, signal: AbortSignal) {
      let answer
      try {
        answer = await lookup(server, name + '.', signal)
        signal.throwIfAborted()
      } catch (error) {
        addresses.delete(name)
        throw error
      }
      if (
        !Array.isArray(answer) ||
        !answer.length ||
        answer.length > 32 ||
        ![...answer].every((ip) => publicTarget(ip) && !blocked.check(ip))
      )
        throw deny()
      return answer[0]!
    }
    return async (input: Request) => {
      const { method, signal } = input
      signal.throwIfAborted()
      const url = new URL(input.url)
      const route = url.pathname + url.search
      if (
        url.origin !== 'http://localhost' ||
        url.hash ||
        !['GET', 'HEAD'].includes(method) ||
        input.body ||
        !within(route, '/https')
      )
        throw deny()
      const [, , hostname, ...path] = url.pathname.split('/')
      if (
        !hostname ||
        !validName(hostname) ||
        !hostname.includes('.') ||
        zones.some((zone) => hostname === zone || hostname.endsWith('.' + zone))
      )
        throw deny()
      let address = addresses.get(hostname)
      if (!address) {
        if (names.size >= 8 && !names.has(hostname)) throw deny()
        names.add(hostname)
        address = pin(hostname, signal)
        addresses.set(hostname, address)
      }
      const target = {
        kind: 'https',
        hostname,
        port: 443,
        address: await address,
      } as const
      signal.throwIfAborted()
      return send(
        target,
        new Request('http://localhost/' + path.join('/') + url.search, {
          method,
          signal,
          redirect: 'error',
          credentials: 'omit',
        }),
      )
    }
  }
}
