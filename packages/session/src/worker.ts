import {
  BaseDisk,
  createKernel,
  checkSupport,
  policyBackend,
  wispBackend,
} from 'unkernel/web'
import { publishGuest } from '@potty/unkernel-netbird'
import { joinNetbird } from './netbird.ts'
import { internetBackend } from './internet.ts'
import { startBridge } from './bridge.ts'
import { postResponses } from '../../network/src/fetch.ts'
import { sha256 } from '@noble/hashes/sha2.js'
import { makeAdapter } from '../../sidecar/src/engine.ts'
import {
  Ghostty,
  CellFlags,
  Key,
  KeyAction,
} from '@gkoreli/ghostty-vt-js/browser-terminal'
import { installEffects } from 'potty-vt-effects'
import { pasteText } from 'potty-vt-paste'
import { ptyProvider } from './pty.ts'
import { networkPolicy } from './options.ts'
import type { KernelHandle } from 'unkernel/web'

import type { Channel, Event } from './index.ts'

import type { GuestConfig, GuestRequest } from './types.ts'

import type { EngineInstance } from '../../sidecar/src/engine-types.ts'

async function install(vm: KernelHandle, tool: GuestConfig['tools'][number]) {
  const response = await fetch(tool.url, {
    redirect: 'error',
    credentials: 'omit',
  })
  if (!response.ok || !response.body)
    throw Error('Cannot fetch guest tool ' + tool.name)
  const target = '/tmp/potty-bin/' + tool.name
  const process = await vm.spawn(
    '/bin/sh',
    [
      '-c',
      'umask 077 && mkdir -p /tmp/potty-bin && cat > "$1"',
      'install',
      target,
    ],
    { pty: false },
  )
  const hash = sha256.create()
  let count = 0
  const digest = new TransformStream({
    transform(chunk, controller) {
      count += chunk.length
      if (count > 320 * 1024 * 1024) throw Error('Guest tool exceeds 320 MiB')
      hash.update(chunk)
      controller.enqueue(chunk)
    },
  })
  const [result] = await Promise.all([
    process.ended,
    process.stdout.cancel(),
    process.stderr.cancel(),
    response.body.pipeThrough(digest).pipeTo(process.stdin),
  ])
  if (result.type !== 'exit' || result.code !== 0)
    throw Error('Failed to install ' + tool.name)
  if (
    Array.from(hash.digest(), (b) => b.toString(16).padStart(2, '0')).join(
      '',
    ) !== tool.sha256
  )
    throw Error('Guest tool digest mismatch')
  if ((await vm.exec('chmod', ['700', target])).exitCode !== 0)
    throw Error('Cannot make guest tool executable')
}

// Small, pinned images also work on simple static hosts without Range support.
// Verify the image before attempting enrollment with a one-off key.

async function verifiedImage({
  url,
  sha256: expected,
}: {
  url: string
  sha256: string
}) {
  const response = await fetch(url, {
    mode: 'same-origin',
    credentials: 'omit',
    redirect: 'error',
  })
  if (!response.ok) throw Error('Missing guest image')
  const bytes = new Uint8Array(await response.arrayBuffer())
  const digest = Array.from(sha256(bytes), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('')
  if (digest !== expected) throw Error('Guest image digest mismatch')
  return new BaseDisk({
    size: bytes.length,
    identity: digest,
    read: (offset, length) => bytes.subarray(offset, offset + length),
  })
}

async function boot({
  assets,
  distro,
  proxy,
  network,
  internet,
  netbird,
  memoryMiB,
  sessionLimit,
  tools,
}: GuestConfig) {
  const support = await checkSupport()
  if (!support.ok) throw Error(support.problems.join(' '))
  const response = await fetch(new URL('ghostty.wasm', assets))
  if (!response.ok) throw Error('Missing Ghostty WASM')
  const bytes = await response.arrayBuffer()
  if (
    Array.from(sha256(new Uint8Array(bytes)), (b) =>
      b.toString(16).padStart(2, '0'),
    ).join('') !== VT_HASH
  )
    throw Error('Incorrect libghostty-vt build')
  const module = await WebAssembly.compile(bytes)
  const adapter = makeAdapter({
    CellFlags,
    Key,
    KeyAction,
    installEffects,
    pasteText,
  })
  const image =
    typeof distro === 'object' ? await verifiedImage(distro) : distro
  if (netbird)
    vpn = await joinNetbird(assets, {
      ...netbird,
      onAuth: (auth) => postMessage({ auth }),
    })
  const net = vpn
    ? vpn.backend
    : internet
      ? policyBackend(
          internetBackend(internet.hosts),
          networkPolicy(internet),
          {
            connectByName: true,
          },
        )
      : proxy
        ? policyBackend(wispBackend(proxy.url), networkPolicy(proxy), {
            connectByName: true,
          })
        : undefined
  const vm = await createKernel({
    kernel: new URL('unkernel.wasm', assets).href,
    // Already inside Potty’s worker. A policy callback cannot cross a second worker boundary.
    worker: false,
    cpus: 1,
    memoryMiB,
    distro: image,
    net,
  })
  for (const tool of tools) await install(vm, tool)

  const services: Awaited<ReturnType<typeof publishGuest>>[] = []
  if (vpn)
    for (const rule of netbird?.publish ?? [])
      services.push(await publishGuest(vpn.peer, vm, rule))
  if (network)
    await startBridge(vm, (body, signal) =>
      postResponses(network, body, signal),
    )
  return ptyProvider({
    project: 'Unkernel Linux',
    sessionLimit,
    createTerminal: (size) =>
      adapter(
        Ghostty.fromInstance(
          new WebAssembly.Instance(module, {}) as unknown as EngineInstance,
        ),
        size,
      ),
    spawn: ({ cols, rows, argv }) => {
      const [program, ...args] = argv ?? ['/bin/sh', '-i']
      return vm.spawn(program, args, {
        cols,
        rows,
        env: { TERM: 'xterm-256color', PS1: 'potty$ ' },
      })
    },
    async shutdown() {
      await Promise.allSettled(services.map((service) => service.close()))
      await vm.stop()
    },
  })
}

let provider: ReturnType<typeof ptyProvider> | undefined

let vpn: Awaited<ReturnType<typeof joinNetbird>> | undefined

let unsubscribe: (() => void) | undefined
type Viewer = {
  busy: boolean
  latest: Event | null
  deliver(event: Event): void
  channel?: Channel
}

const peers: Map<number, Viewer> = new Map()
function guest() {
  if (!provider) throw Error('Guest has not started')
  return provider
}

async function handle({ method, key, payload }: GuestRequest) {
  if (method === 'boot') {
    provider = await boot(payload)
    return
  }
  if (method === 'dispose') {
    unsubscribe?.()
    await Promise.allSettled([provider?.dispose(), vpn?.backend.close()])
    return
  }
  if (
    method === 'selectNetbirdExit' ||
    method === 'netbirdStatus' ||
    method === 'observeNetbird'
  ) {
    if (!vpn) throw Error('Guest network unavailable')
    if (method === 'selectNetbirdExit') return vpn.peer.selectExit(payload)
    if (method === 'netbirdStatus') return vpn.peer.status()
    unsubscribe?.()
    unsubscribe = payload
      ? vpn.peer.onStatus((networkStatus) => postMessage({ networkStatus }))
      : undefined
    return
  }
  if (method === 'setSessionLimit') return guest().setSessionLimit(payload)
  if (method === 'list') return guest().list()
  if (method === 'open') {
    const viewerKey = key
    const peer: Viewer = { busy: false, latest: null, deliver }

    function deliver(event: Event) {
      if (!peers.has(viewerKey)) return
      if (event.type === 'snapshot') {
        if (peer.busy) {
          peer.latest = event
          return
        }
        peer.busy = true
      }
      if (event.type === 'exit' || event.type === 'error') {
        if (peer.latest) postMessage({ key: viewerKey, event: peer.latest })
        peers.delete(viewerKey)
      }
      postMessage({ key: viewerKey, event })
    }
    peers.set(key, peer)
    try {
      peer.channel = await guest().open(payload, deliver)
      return peer.channel.id
    } catch (e) {
      peers.delete(key)
      throw e
    }
  }
  const peer = peers.get(key)
  if (method === 'detach') {
    peers.delete(key)
    await peer?.channel?.detach()
    return
  }
  if (method === 'ack') {
    if (!peer) return
    peer.busy = false
    const frame = peer.latest
    peer.latest = null
    if (frame) peer.deliver(frame)
    return
  }
  if (method === 'send' && peer?.channel?.send(payload)) return
  throw Error('Session no longer writable')
}
self.onmessage = async ({ data }: MessageEvent<GuestRequest>) => {
  try {
    const value = await handle(data)
    if (data.request) postMessage({ request: data.request, value })
  } catch (e) {
    postMessage({ request: data.request, error: e.message })
  }
}
