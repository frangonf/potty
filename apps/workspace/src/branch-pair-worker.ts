/// <reference lib="esnext.disposable" />
import { checkSupport, createKernel, type KernelHandle } from 'unkernel/web'
import { GUEST_BUILD } from '../../../packages/protocol/src/files.ts'
import { publishGuest } from '../../../packages/unkernel-netbird/src/publish.ts'
import { verifiedBytes } from '../../../packages/session/src/verified-bytes.ts'
import { createAppServer, startApp } from '../../../packages/session/src/app.ts'
import { openAppImage } from '../../../packages/session/src/app-image.ts'
import { peerHttp } from '../../../packages/session/src/app-iroh.ts'
import { irohNetwork } from '../../../packages/session/src/iroh.ts'
import { guestOptions } from '../../../packages/session/src/options.ts'
import type { GuestOptions } from '@potty/session/guest'

// The lab packages only the reviewed Field notes fixture. Its untrusted
// preview receives a request port, never the relay, peer or control channel.
declare const APP: NonNullable<GuestOptions['app']>
declare const DISTRO: string
const port = 3000
const assets = new URL('/potty/', location.href).href
let vm: KernelHandle | undefined
let link: ReturnType<typeof irohNetwork> | undefined
let service: Awaited<ReturnType<typeof publishGuest>> | undefined
let preview: ReturnType<typeof createAppServer> | undefined
let started = false
let stopped = false

async function boot() {
  const support = await checkSupport()
  if (!support.ok) throw Error('Unsupported guest')
  const { app, distro } = guestOptions(
    { app: APP, distro: DISTRO },
    location.origin,
  )
  if (app?.port !== port || typeof distro !== 'string')
    throw Error('Invalid branch fixture')
  const [kernel, bundle, image] = await Promise.all([
    verifiedBytes(assets + 'unkernel.wasm', GUEST_BUILD),
    verifiedBytes(app.url, app.sha256),
    app.prefetch ? openAppImage(distro, app.prefetch) : distro,
  ])
  // The guest has only loopback. The publisher bridges incoming connections
  // to a single port via vsock and never installs a network backend in Linux.
  vm = await createKernel({
    kernel,
    distro: image,
    memoryMiB: 384,
    cpus: 1,
    worker: false,
  })
  await startApp(vm, bundle, app)
}

async function stop() {
  if (stopped) return
  stopped = true
  preview?.cancelAll()
  await Promise.allSettled([service?.close(), link?.close(), vm?.stop()])
  postMessage('stopped')
}

async function receive({ data, ports }: MessageEvent) {
  if (stopped) return
  if (data.type === 'stop') return stop()
  if (data.type === 'start' && !started) {
    started = true
    const { mode, relay } = data
    if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(relay))
      throw Error('Expected the local relay')
    const config = guestOptions(
      { iroh: { mode, relay, port } },
      location.origin,
    ).iroh!
    if (config.mode === 'publish') await boot()
    if (stopped) return
    const wasm: {
      default(): Promise<unknown>
      startPreview(
        relay: string,
        publish: boolean,
      ): Promise<Parameters<typeof irohNetwork>[1]>
    } = await import(new URL('iroh.js', assets).href)
    await wasm.default()
    link = irohNetwork(
      config,
      await wasm.startPreview(config.relay, config.mode === 'publish'),
    )
    postMessage({ id: link.id })
  } else if (data.type === 'pair' && link) {
    link.pair(data.id)
    if (vm) {
      let connections = 0
      const guest = vm
      service = await publishGuest(
        link,
        {
          async connect(destination, options) {
            const socket = await guest.connect(destination, options)
            postMessage({ connections: ++connections })
            return socket
          },
        },
        { port, guestPort: port },
      )
      service.closed.catch(() => {
        if (!stopped) postMessage('failed')
      })
    } else preview = createAppServer(peerHttp(link.backend, port))
    postMessage('paired')
  } else if (data.type === 'serve' && preview && ports[0]) {
    preview.serve(ports[0])
  } else throw Error('Invalid paired lab operation')
}
onmessage = (event) => {
  receive(event).catch(() => {
    if (!stopped) postMessage('failed')
  })
}
