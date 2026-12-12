export function guestOptions(
  { assets = '/potty/', distro, proxy, memoryMiB = 384 } = {},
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
  if (proxy) {
    const u = new URL(proxy.url)
    if (
      u.protocol !== 'wss:' ||
      u.username ||
      u.password ||
      u.search ||
      u.hash ||
      !Array.isArray(proxy.hosts) ||
      !proxy.hosts.length ||
      proxy.hosts.some(
        (h) =>
          typeof h !== 'string' ||
          !/^([a-z0-9][a-z0-9-]*\.)+[a-z]{2,}$/.test(h),
      )
    )
      throw Error('Use a trusted WSS endpoint and explicit HTTPS hosts')
    const page = new URL(origin)
    if (
      page.protocol !== 'https:' &&
      !['127.0.0.1', 'localhost', '[::1]'].includes(page.hostname)
    )
      throw Error('Networking requires HTTPS or localhost')
  }
  const root = local(assets)
  if (!root.endsWith('/')) throw Error('Asset directory needs a trailing slash')
  return {
    assets: root,
    distro: distro === undefined ? undefined : local(distro),
    proxy,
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
