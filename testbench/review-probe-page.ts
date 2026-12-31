// This module is bundled only into the trusted probe page. Nothing from the
// untrusted document gets a Playwright binding or control of a host URL.
import {
  createEnvironment,
  readArtifact,
  type Environment,
  type ReviewDisk,
} from '../packages/session/dist/environment.mjs'
import {
  mountPreview,
  type Preview,
} from '../packages/session/dist/preview.mjs'

let app: Environment | undefined
let view: Preview | undefined
const offline = Promise.withResolvers<void>()

const probe = {
  async start(input: { sha256: string; disk: ReviewDisk; services: number }) {
    const response = await fetch('/input', {
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
    })
    if (!response.ok) throw Error()
    const artifact = await readArtifact(await response.blob(), {
      sha256: input.sha256,
    })
    app = createEnvironment({
      artifact,
      disk: input.disk,
      mode: 'review',
      cache: false,
      egress: false,
    })
    await app.start()
    if (
      app.egress ||
      app.state !== 'ready' ||
      app.services().length !== input.services
    )
      throw Error()
  },
  async ready(index: number) {
    const name = app!.services()[index]!
    const { health } = app!.manifest.services[name]!
    const result = await app!.fetchGuest(
      new Request('http://localhost' + (health ?? '/'), {
        credentials: 'omit',
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
      }),
      name,
    )
    await result.body?.cancel()
    // Match the runtime's contract. A listener without an explicit health
    // path only needs to answer HTTP, including an API with no GET / route.
    if (health && !result.ok) throw Error()
  },
  async attach(origin: string) {
    const first = Promise.withResolvers<void>()
    let initial = true
    view = mountPreview(document.querySelector('main')!, {
      origin,
      environment: {
        signal: app!.signal,
        async fetch(request) {
          first.resolve()
          // The installed display has a worker. Wait until the driver has
          // cut off networking and shut its server before returning PR bytes.
          await offline.promise
          const response = await app!.fetch(request)
          if (initial) {
            initial = false
            if (
              request.url !== 'http://localhost/' ||
              !response.ok ||
              response.headers.get('content-type')?.split(';')[0] !==
                'text/html'
            ) {
              await response.body?.cancel()
              throw Error()
            }
          }
          return response
        },
      },
    })
    await Promise.race([first.promise, view.ready])
  },
  async render() {
    if (navigator.onLine) throw Error()
    offline.resolve()
    await view!.ready
  },
  async dispose() {
    view?.dispose()
    await app?.dispose()
    if (app && app.state !== 'disposed') throw Error()
  },
}
export type ProbeWindow = Window & { probe: typeof probe }
Object.assign(window, { probe })
