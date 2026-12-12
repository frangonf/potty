import { networkOptions } from '../network/index.mjs'
import { publicIP } from './netbird.mjs'
export function guestOptions(
  {
    assets = '/potty/',
    distro,
    proxy,
    network,
    internet,
    netbird,
    tools = [],
    memoryMiB = 384,
  } = {},
  origin,
) {
  const local = (value) => {
    const url = new URL(value, origin)
    if (
      url.origin !== origin ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !['https:', 'http:'].includes(url.protocol)
    )
      throw Error('Use same-origin assets')
    return url.href
  }
  if (!Number.isInteger(memoryMiB) || memoryMiB < 256 || memoryMiB > 4096)
    throw Error('Invalid guest memory budget')
  if ([proxy, network, internet, netbird].filter(Boolean).length > 1)
    throw Error('Choose a single network provider')
  let enrollment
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
    if (
      typeof setupKey !== 'string' ||
      !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(setupKey)
    )
      throw Error('Use a NetBird setup key')
    if (
      typeof managementURL !== 'string' ||
      !/^https:\/\/[^/?#@\s\\]+\/?$/.test(managementURL)
    )
      throw Error('Use an HTTPS NetBird management origin')
    enrollment = {
      managementURL: new URL(managementURL).origin,
      setupKey: setupKey.toUpperCase(),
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
  const validHosts = (hosts) =>
    Array.isArray(hosts) &&
    hosts.length > 0 &&
    hosts.every(
      (h) =>
        typeof h === 'string' && /^([a-z0-9][a-z0-9-]*\.)+[a-z]{2,}$/.test(h),
    )
  if (internet && (!validHosts(internet.hosts) || internet.hosts.length > 128))
    throw Error('Expected explicit internet preview hosts')
  if (proxy) {
    const u = new URL(proxy.url)
    if (
      u.protocol !== 'wss:' ||
      u.username ||
      u.password ||
      u.search ||
      u.hash ||
      !validHosts(proxy.hosts)
    )
      throw Error('Use a trusted WSS endpoint and explicit HTTPS hosts')
    const page = new URL(origin)
    if (
      page.protocol !== 'https:' &&
      !['127.0.0.1', 'localhost', '[::1]'].includes(page.hostname)
    )
      throw Error('Networking requires HTTPS or localhost')
  }
  if (
    !Array.isArray(tools) ||
    tools.length > 8 ||
    new Set(tools.map((t) => t.name)).size !== tools.length
  )
    throw Error('Expected up to eight distinct tools')
  const binaries = tools.map(({ name, url, sha256 }) => {
    if (
      typeof name !== 'string' ||
      !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(name) ||
      typeof sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(sha256) ||
      typeof url !== 'string'
    )
      throw Error('Invalid guest tool')
    return { name, url: local(url), sha256 }
  })
  let image
  if (typeof distro === 'string') image = local(distro)
  else if (distro !== undefined) {
    if (
      typeof distro?.url !== 'string' ||
      typeof distro.sha256 !== 'string' ||
      !/^[0-9a-f]{64}$/.test(distro.sha256)
    )
      throw Error('Invalid guest image')
    image = { url: local(distro.url), sha256: distro.sha256 }
  }
  const root = local(assets)
  if (!root.endsWith('/')) throw Error('Asset directory needs a trailing slash')
  return {
    assets: root,
    tools: binaries,
    distro: image,
    proxy,
    netbird: enrollment,
    internet: internet ? { hosts: internet.hosts } : undefined,
    network: networkOptions(network, origin),
    memoryMiB,
  }
}
export function networkPolicy({ hosts }) {
  const allowed = new Set(hosts)
  return ({ transport, port, protocol, name }) =>
    transport === 'tcp' &&
    port === 443 &&
    protocol === 'tls' &&
    allowed.has(name)
}
