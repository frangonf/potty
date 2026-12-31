import wire from '../../protocol/src/wire.ts'
import { networkOptions } from '../../network/src/index.ts'
import { validateFiles } from '../../protocol/src/files.ts'
import { enrollmentOptions, allowedPorts } from '../../netbird/src/options.ts'
import { IMAGE_BLOCK, IMAGE_REQUEST } from './app-limits.ts'
import type { NetPolicy } from 'unkernel/web'

import { parseReview } from '../../protocol/src/review.ts'
import { hex, validateDisk } from './review-disk.ts'
import type { ReviewInput } from './review-types.ts'
import type { GuestOptions } from './guest.ts'

export function guestOptions(
  {
    assets = '/potty/',
    distro,
    proxy,
    network,
    internet,
    netbird,
    iroh,
    app,
    tools = [],
    workFiles,
    review,
    memoryMiB = 384,
    initialSize = { cols: 80, rows: 24 },
    sessionLimit = wire.DEFAULT_SESSION_LIMIT,
  }: GuestOptions | undefined = {},
  origin: string,
) {
  wire.validateSessionLimit(sessionLimit)
  if (!wire.dimensions(initialSize))
    throw Error('Invalid initial guest dimensions')
  if (
    review !== undefined &&
    (workFiles !== undefined ||
      distro !== undefined ||
      tools.length ||
      proxy ||
      network ||
      internet ||
      netbird ||
      iroh ||
      app)
  )
    throw Error('A review requires a dedicated offline guest')
  if (workFiles !== undefined) {
    if (
      distro !== undefined ||
      tools.length ||
      proxy ||
      network ||
      internet ||
      netbird ||
      iroh
    )
      throw Error('Work files require the offline built-in guest')
    validateFiles(workFiles)
  }
  const local = (value: string) => {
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
  if ([proxy, network, internet, netbird, iroh].filter(Boolean).length > 1)
    throw Error('Choose a single network provider')
  if (app && (workFiles || proxy || network || internet || netbird || iroh))
    throw Error('An app bundle requires an offline guest')
  const enrollment = enrollmentOptions(netbird, origin)
  if (enrollment && netbird?.publish !== undefined) {
    const rules = netbird.publish
    if (!Array.isArray(rules)) throw Error('Expected TCP guest port mappings')
    allowedPorts(rules.map((rule) => rule?.port))
    enrollment.publish = rules.map(({ port, guestPort }) => {
      allowedPorts([guestPort])
      return { port, guestPort }
    })
  }
  const validHosts = (hosts: unknown) =>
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

  let image: GuestOptions['distro']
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
    review:
      review === undefined
        ? undefined
        : reviewOptions(review, local, memoryMiB),
    workFiles,
    tools: binaries,
    distro: image,
    proxy,
    netbird: enrollment,
    iroh: irohOptions(iroh, origin),
    app: appOptions(app, local, image),
    internet: internet ? { hosts: internet.hosts } : undefined,
    network: networkOptions(network, origin),
    memoryMiB,
    initialSize: { cols: initialSize.cols, rows: initialSize.rows },
    sessionLimit,
  }
}

function reviewOptions(
  input: ReviewInput,
  local: (url: string) => string,
  memoryMiB: number,
): ReviewInput {
  if (
    !input ||
    !hex(input.sha256) ||
    !(input.bytes instanceof Uint8Array) ||
    !['review', 'development'].includes(input.mode) ||
    (input.startup !== undefined &&
      !['strict', 'inspect'].includes(input.startup)) ||
    (input.egress !== undefined && typeof input.egress !== 'boolean') ||
    (input.cache !== undefined && typeof input.cache !== 'boolean')
  )
    throw Error('Invalid review options')
  const { manifest } = parseReview(input.bytes)
  if (manifest.memoryMiB !== memoryMiB)
    throw Error('Approve the requested review memory budget')
  if (input.mode === 'development' && !manifest.development)
    throw Error('No development service')
  const changes = input.changes ?? []
  validateFiles(changes)
  if (changes.some((f) => !manifest.editable.includes(f.path)))
    throw Error('Unselected review change')
  return {
    bytes: new Uint8Array(input.bytes),
    sha256: input.sha256,
    disk: validateDisk(input.disk, local),
    mode: input.mode,
    cache: input.cache,
    startup: input.startup,
    egress: input.egress,
    changes: changes.map(({ path, bytes }) => ({
      path,
      bytes: new Uint8Array(bytes),
    })),
  }
}

export function networkPolicy({ hosts }: { hosts: string[] }): NetPolicy {
  const allowed = new Set(hosts)
  return ({ transport, port, protocol, name }) =>
    transport === 'tcp' &&
    port === 443 &&
    protocol === 'tls' &&
    name !== undefined &&
    allowed.has(name)
}

function appOptions(
  app: GuestOptions['app'],
  local: (value: string) => string,
  image: GuestOptions['distro'],
): GuestOptions['app'] {
  if (app === undefined) return
  const { url, sha256, argv, port, prefetch } = app
  // The guest runs the app without root, so it cannot use a privileged port.
  if (
    typeof url !== 'string' ||
    typeof sha256 !== 'string' ||
    !/^[0-9a-f]{64}$/.test(sha256) ||
    !Number.isInteger(port) ||
    port < 1024 ||
    port > 65535
  )
    throw Error('Invalid app bundle')
  wire.validateArgv(argv)
  const bundle = { url: local(url), sha256, argv: argv.slice(), port }
  if (prefetch === undefined) return bundle
  // Hints cannot turn a whole-image digest check into a partial download.
  if (
    typeof image !== 'string' ||
    typeof prefetch?.sha256 !== 'string' ||
    !/^[0-9a-f]{64}$/.test(prefetch.sha256) ||
    !image.endsWith('/base.' + prefetch.sha256.slice(0, 16) + '.erofs') ||
    !Number.isSafeInteger(prefetch.bytes) ||
    !Array.isArray(prefetch.ranges) ||
    !prefetch.ranges.length ||
    prefetch.ranges.length > 256
  )
    throw Error('Invalid image prefetch profile')
  let budget = 64 * 1024 * 1024
  const ranges: [number, number][] = []
  for (const range of prefetch.ranges) {
    if (!Array.isArray(range) || range.length !== 2)
      throw Error('Invalid image prefetch range')
    const [offset, length] = range
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      offset % IMAGE_BLOCK ||
      !Number.isSafeInteger(length) ||
      length <= 0 ||
      length % IMAGE_BLOCK ||
      // HttpBase splits at cache boundaries and around pending chunks.
      // Keep hints disjoint without reordering the first-use sequence.
      (offset % IMAGE_REQUEST) + length > IMAGE_REQUEST ||
      ranges.some(
        ([start, size]) => offset < start + size && start < offset + length,
      ) ||
      offset + length > prefetch.bytes ||
      length > budget
    )
      throw Error('Invalid image prefetch range')
    budget -= length
    ranges.push([offset, length])
  }
  return {
    ...bundle,
    prefetch: { sha256: prefetch.sha256, bytes: prefetch.bytes, ranges },
  }
}

function irohOptions(config: GuestOptions['iroh'], origin: string) {
  if (config === undefined) return
  const { mode, relay, port } = config
  if (
    (mode !== 'dial' && mode !== 'publish') ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535
  )
    throw Error('Expected one Iroh role and TCP port')
  const page = new URL(origin)
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(page.hostname)
  const url = URL.parse(relay)
  if (
    !url ||
    (page.protocol !== 'https:' && !(local && page.protocol === 'http:')) ||
    (url.protocol !== 'https:' &&
      !(local && url.protocol === 'http:' && url.hostname === '127.0.0.1')) ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  )
    throw Error(
      'Enter an HTTPS relay origin without a path, or a loopback demo relay',
    )
  return { mode, relay: url.origin, port }
}
