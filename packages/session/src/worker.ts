import { imageDelta } from '../../protocol/src/images.ts'
import { verifiedBytes } from './verified-bytes.ts'
import {
  BaseDisk,
  createKernel,
  checkSupport,
  policyBackend,
  wispBackend,
} from 'unkernel/web'
import { publishGuest } from '@potty/unkernel-netbird'
import { joinIroh } from './iroh.ts'
import { joinNetbird } from './netbird.ts'
import { internetBackend } from './internet.ts'
import { startBridge } from './bridge.ts'
import { createAppServer, startApp } from './app.ts'
import { openAppImage } from './app-image.ts'
import { prepareReview, reviewMachine } from './review-host.ts'
import type { ReviewGuest, ReviewStep, RuntimePlan } from './review-types.ts'
import { installedWasm } from './review-cache.ts'
import { postResponses } from '../../network/src/fetch.ts'
import { sha256 } from '@noble/hashes/sha2.js'
import { makeAdapter } from '../../sidecar/src/engine.ts'
import {
  GUEST_BUILD,
  validateRecipe,
  runtimeFiles,
} from '../../protocol/src/files.ts'
import { WorkFiles, executeRecipe } from './work-files.ts'
import type { WorkFile } from './guest.ts'
import { CommandPty } from './command-pty.ts'
import { ptyProvider } from './pty.ts'
import { networkPolicy } from './options.ts'
import type { KernelHandle } from 'unkernel/web'

import type { Channel, Event } from './index.ts'

import type { GuestConfig, GuestRequest } from './types.ts'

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

async function verifiedImage({ url, sha256 }: { url: string; sha256: string }) {
  const bytes = await verifiedBytes(url, sha256)
  return new BaseDisk({
    size: bytes.length,
    identity: sha256,
    read: (offset, length) => bytes.subarray(offset, offset + length),
  })
}

async function workGuest(
  assets: string,
  files: WorkFile[],
  readOnly: boolean,
  memoryMiB = 384,
) {
  const fs = new WorkFiles(files)
  const kernel = await verifiedBytes(
    new URL('unkernel.wasm', assets).href,
    GUEST_BUILD,
  )
  const vm = await createKernel({ kernel, worker: false, cpus: 1, memoryMiB })
  try {
    await vm.mount('/work', fs, { readOnly })
    return { vm, fs }
  } catch (error) {
    await vm.stop()
    throw error
  }
}

let work: WorkFiles | undefined
let commands: CommandPty | undefined

function progress(reviewStep: ReviewStep) {
  const key = 'potty:review:' + reviewStep
  performance.clearMarks(key)
  performance.mark(key)
  postMessage({ reviewStep })
}
async function terminalForReview(assets: string, cache?: boolean) {
  const bytes = await installedWasm({
    url: new URL('ghostty.wasm', assets).href,
    expected: VT_HASH,
    size: VT_BYTES,
    cache,
  })
  return makeAdapter(await WebAssembly.compile(bytes))
}
type Standby = {
  machine: Awaited<ReturnType<typeof prepareReview>>
  terminal: Awaited<ReturnType<typeof terminalForReview>>
}
let standby: Standby | undefined
async function prepare(plan: RuntimePlan) {
  const support = await checkSupport()
  if (!support.ok) throw Error('Unsupported runtime')
  progress('assets')
  const [machine, terminal] = await Promise.all([
    prepareReview(plan, progress),
    terminalForReview(plan.assets, plan.cache),
  ])
  return { machine, terminal }
}

async function boot({
  commandShell,
  review,
  assets,
  distro,
  proxy,
  network,
  internet,
  netbird,
  iroh,
  app,
  memoryMiB,
  initialSize,
  sessionLimit,
  tools,
  workFiles,
}: GuestConfig) {
  if (
    commandShell &&
    (workFiles?.length !== 0 ||
      sessionLimit !== 1 ||
      tools.length ||
      distro ||
      review ||
      app ||
      network ||
      internet ||
      netbird ||
      iroh ||
      proxy)
  )
    throw Error('Expected an offline command shell')
  const support = await checkSupport()
  if (!support.ok) throw Error(support.problems.join(' '))
  if (review) {
    const prepared = standby
    standby = undefined
    if (!prepared) progress('assets')
    const pending = reviewMachine(
      review,
      assets,
      () => guest().closeSessions(),
      progress,
      prepared?.machine,
    )
    const terminal =
      prepared?.terminal ?? terminalForReview(assets, review.cache)
    const [machine, createTerminal] = await Promise.all([
      pending,
      terminal,
    ]).catch((error) => {
      void pending.then((owner) => owner.shutdown()).catch(() => {})
      throw error
    })
    reviewGuest = machine.review
    progress('attach')
    return ptyProvider({
      spawn: machine.spawn,
      shutdown: machine.shutdown,
      createTerminal,
      initialSize,
      sessionLimit,
      project: 'Review guest',
    })
  }
  const response = await fetch(new URL('ghostty.wasm', assets))
  if (!response.ok) throw Error('Missing Ghostty WASM')
  const bytes = await response.arrayBuffer()
  if (
    Array.from(sha256(new Uint8Array(bytes)), (b) =>
      b.toString(16).padStart(2, '0'),
    ).join('') !== VT_HASH
  )
    throw Error('Incorrect libghostty-vt build')
  const createTerminal = makeAdapter(await WebAssembly.compile(bytes))
  const image =
    typeof distro === 'object'
      ? await verifiedImage(distro)
      : app?.prefetch && distro
        ? await openAppImage(distro, app.prefetch)
        : distro
  if (netbird)
    vpn = await joinNetbird(assets, {
      ...netbird,
      onAuth: (auth) => postMessage({ auth }),
    })
  if (iroh) link = await joinIroh(assets, iroh)
  const net =
    link?.backend ??
    vpn?.backend ??
    (internet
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
        : undefined)
  const project =
    workFiles && (await workGuest(assets, workFiles, false, memoryMiB))
  work = project?.fs
  const machine = {
    kernel: new URL('unkernel.wasm', assets).href,
    // Already inside Potty’s worker. A policy callback cannot cross a second worker boundary.
    worker: false,
    cpus: 1,
    memoryMiB,
    distro: image,
    net,
  } as const
  let vm = project?.vm ?? (await createKernel(machine))
  for (const tool of tools) await install(vm, tool)

  const services: Awaited<ReturnType<typeof publishGuest>>[] = []
  if (vpn)
    for (const rule of netbird?.publish ?? [])
      services.push(await publishGuest(vpn.peer, vm, rule))
  if (link && iroh?.mode === 'publish')
    services.push(
      await publishGuest(link, vm, { port: iroh.port, guestPort: iroh.port }),
    )
  if (network)
    await startBridge(vm, (body, signal) =>
      postResponses(network, body, signal),
    )
  if (commandShell) {
    commands = new CommandPty(vm, (commandStarted) =>
      postMessage({ commandStarted }),
    )
  }
  const sessions = ptyProvider({
    filterOutput: commands?.feed.bind(commands),
    project: 'Unkernel Linux',
    sessionLimit,
    initialSize,
    createTerminal,
    spawn: ({ cols, rows, argv }) => {
      if (commands) return commands.spawn({ cols, rows })
      const [program, ...args] = argv ?? ['/bin/sh', '-i']
      return vm.spawn(program, args, {
        cwd: project ? '/work' : undefined,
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
  if (app) {
    await startApp(vm, await verifiedBytes(app.url, app.sha256), app)
    // Taken before any terminal or preview can change the app's data.
    const restore = await vm.snapshot()
    let restoring: Promise<void> | undefined
    const server = createAppServer(async (path, init) => {
      if (restoring) throw Error('The guest is resetting')
      return vm.fetch(`http://localhost:${app.port}${path}`, init)
    })
    preview = {
      serve(port) {
        if (restoring) {
          port.close()
          throw Error('The guest is resetting')
        }
        server.serve(port)
      },
      reset() {
        if (restoring) return restoring
        server.cancelAll()
        // Reject late requests during restore. A failed restore is final.
        restoring = (async () => {
          await sessions.closeSessions()
          await vm.stop()
          vm = await createKernel({ ...machine, restore })
          restoring = undefined
        })()
        return restoring
      },
    }
  }
  return sessions
}

let reviewGuest: ReviewGuest | undefined
const sockets = new Map<number, AbortController>()
let preview:
  { serve(port: MessagePort): void; reset(): Promise<void> } | undefined
let provider: ReturnType<typeof ptyProvider> | undefined

let link: Awaited<ReturnType<typeof joinIroh>> | undefined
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
  if (method === 'recipe') {
    const { assets, files, recipe } = payload
    validateRecipe(recipe, files)
    const { vm } = await workGuest(assets, runtimeFiles(recipe, files), true)
    try {
      return await executeRecipe(vm, recipe)
    } finally {
      await vm.stop()
    }
  }
  if (method === 'readWorkFiles') {
    if (!work) throw Error('Work files disabled')
    return work.select(payload)
  }
  if (method === 'boot') {
    provider = await boot(payload)
    return link?.id
  }
  if (method === 'command') {
    if (!commands || !peers.size) throw Error('No command shell')
    const report = await commands.run(payload)
    // Flush a coalesced screen before resolving this command. A slow
    // renderer can still have an earlier frame awaiting acknowledgement.
    for (const [key, peer] of peers) {
      if (peer.latest) postMessage({ key, event: peer.latest })
      peer.latest = null
    }
    return report
  }
  if (method === 'pairIroh') {
    if (!link) throw Error('Iroh unavailable')
    return link.pair(payload)
  }
  if (
    method === 'reviewUnavailable' ||
    method === 'reviewListPorts' ||
    method === 'reviewServePort' ||
    method === 'reviewReleasePort' ||
    method === 'reviewEgress' ||
    method === 'reviewServe' ||
    method === 'reviewSocket' ||
    method === 'reviewSocketClose' ||
    method === 'reviewReset' ||
    method === 'reviewRestart' ||
    method === 'reviewWrite' ||
    method === 'reviewFiles'
  ) {
    if (!reviewGuest) throw Error('No review running')
    switch (method) {
      case 'reviewUnavailable':
        return reviewGuest.unavailableServices()
      case 'reviewListPorts':
        return reviewGuest.listPorts()
      case 'reviewServePort':
        return reviewGuest.servePort(key, payload)
      case 'reviewReleasePort':
        return reviewGuest.releasePort(key)
      case 'reviewSocketClose':
        sockets.get(key)?.abort()
        return
      case 'reviewSocket': {
        const { service, path, protocols, channel } = payload
        if (sockets.size >= 16 || sockets.has(key)) {
          channel.postMessage({ type: 'error' })
          channel.close()
          return
        }
        const lifetime = new AbortController()
        sockets.set(key, lifetime)
        try {
          await reviewGuest.webSocket(
            service,
            path,
            protocols,
            channel,
            lifetime.signal,
          )
        } catch {
          channel.postMessage({ type: 'error' })
          channel.close()
        } finally {
          sockets.delete(key)
        }
        return
      }
      case 'reviewEgress':
        return reviewGuest.attachEgress(payload)
      case 'reviewServe':
        return reviewGuest.serve(payload.service, payload.channel)
      case 'reviewReset':
        return reviewGuest.reset()
      case 'reviewRestart':
        return reviewGuest.restart(payload)
      case 'reviewWrite':
        return reviewGuest.write(payload.path, payload.bytes)
      case 'reviewFiles':
        return reviewGuest.files()
    }
  }
  if (method === 'serveApp' || method === 'resetApp') {
    if (!preview) throw Error('No app bundle')
    return method === 'serveApp' ? preview.serve(payload) : preview.reset()
  }
  if (method === 'dispose') {
    unsubscribe?.()
    await Promise.allSettled([
      provider?.dispose(),
      vpn?.backend.close(),
      link?.close(),
    ])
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

    let base: import('./index.ts').Graphics | undefined
    function post(event: Event) {
      if (event.type === 'snapshot') {
        const { graphics } = event.snapshot
        if (graphics)
          event = {
            ...event,
            snapshot: {
              ...event.snapshot,
              graphics: imageDelta(graphics, base),
            },
          }
        base = graphics
      }
      postMessage({ key: viewerKey, event })
    }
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
        if (peer.latest) post(peer.latest)
        peers.delete(viewerKey)
      }
      post(event)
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
  if (method === 'commandInput' && commands && peer?.channel) {
    if (commands.active !== payload.ordinal) return false
    if (peer.channel.send(payload.event)) return true
  }
  if (
    method === 'send' &&
    (!commands || payload.type === 'resize' || payload.type === 'scroll') &&
    peer?.channel?.send(payload)
  )
    return
  throw Error('Session no longer writable')
}
let first = true
let preparing = false
self.onmessage = async ({
  data,
}: MessageEvent<
  GuestRequest | { method: 'prepareRuntime'; payload: RuntimePlan }
>) => {
  const initial = first
  first = false
  if (data.method === 'prepareRuntime') {
    if (!initial) {
      postMessage({ prepared: false })
      return
    }
    preparing = true
    try {
      standby = await prepare(data.payload)
      postMessage({ prepared: true })
    } catch {
      postMessage({ prepared: false })
    } finally {
      preparing = false
    }
    return
  }
  try {
    if (
      preparing ||
      (standby && (data.method !== 'boot' || !data.payload.review))
    )
      throw Error('Runtime awaiting activation')
    const value = await handle(data)
    if (data.request) postMessage({ request: data.request, value })
  } catch (e) {
    postMessage({ request: data.request, error: e.message })
  }
}
