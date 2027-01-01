import type { ReviewManifest } from '../../protocol/src/review.ts'
import type { WorkFile } from '../../protocol/src/files.ts'
import { requestBody, serviceHeaders, uploadBytes } from './review-http.ts'
import { Request as LocalRequest } from './preview-upload-request.ts'

const types: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  js: 'text/javascript',
  mjs: 'text/javascript',
  css: 'text/css',
  json: 'application/json',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  ico: 'image/x-icon',
  webp: 'image/webp',
  txt: 'text/plain',
  woff: 'font/woff',
  woff2: 'font/woff2',
  wasm: 'application/wasm',
  webmanifest: 'application/manifest+json',
}
export function localURL(request: Request) {
  const url = new URL(request.url)
  if (
    url.origin !== 'http://localhost' ||
    url.pathname.startsWith('//') ||
    url.hash
  )
    throw Error('Expected http://localhost/ without a port')
  return url
}
export function router(
  manifest: ReviewManifest,
  active: string[],
  files: WorkFile[],
) {
  const routes = active
    .flatMap((name) =>
      manifest.services[name]!.paths.map((path) => ({ path, name })),
    )
    .sort(
      (a, b) =>
        b.path.length - a.path.length ||
        Number(b.name === manifest.development) -
          Number(a.name === manifest.development),
    )
  const assets = new Map(
    files
      .filter((f) => f.path.startsWith('dist/'))
      .map((f) => [f.path.slice(4), f.bytes]),
  )
  return {
    service(path: string) {
      return routes.find(
        (r) =>
          r.path === '/' || r.path === path || path.startsWith(r.path + '/'),
      )?.name
    },
    asset(request: Request, path: string) {
      if (!['GET', 'HEAD'].includes(request.method))
        return new Response('Unknown route', { status: 404 })
      const found = assets.get(path) ?? assets.get(path + 'index.html')
      const html =
        !found &&
        (path === '/' || request.headers.get('accept')?.includes('text/html'))
      const data = html ? assets.get('/index.html') : found
      if (!data) return new Response('File not found', { status: 404 })
      const ext =
        html || path.endsWith('/')
          ? 'html'
          : path.split('.').at(-1)!.toLowerCase()
      return new Response(
        request.method === 'HEAD' ? null : new Uint8Array(data),
        {
          headers: {
            'content-type': Object.hasOwn(types, ext)
              ? types[ext]!
              : 'application/octet-stream',
            'cache-control': 'no-store',
            'x-content-type-options': 'nosniff',
          },
        },
      )
    },
  }
}

export function grantService(
  serve: (request: Request) => Promise<Response>,
  options: { expiresAt: number; allowWrites?: boolean; signal?: AbortSignal },
  release: () => void,
) {
  const { expiresAt, allowWrites = false } = options
  const lifetime = expiresAt - Date.now()
  if (
    !Number.isSafeInteger(expiresAt) ||
    lifetime <= 0 ||
    lifetime > 3600000 ||
    typeof serve !== 'function' ||
    typeof allowWrites !== 'boolean'
  )
    throw Error('Expected a service grant lasting at most one hour')
  options.signal?.throwIfAborted()
  const controller = new AbortController()
  const timer = setTimeout(close, lifetime)
  let active = 0
  function close() {
    if (controller.signal.aborted) return
    clearTimeout(timer)
    release()
    options.signal?.removeEventListener('abort', close)
    controller.abort()
  }
  options.signal?.addEventListener('abort', close, { once: true })
  const access = { expiresAt, allowWrites, signal: controller.signal, close }
  return {
    access,
    async fetch(request: Request) {
      if (Date.now() >= expiresAt) close()
      controller.signal.throwIfAborted()
      if (!allowWrites && !['GET', 'HEAD'].includes(request.method))
        return new Response('Writes disabled', { status: 403 })
      if (active >= 16) return new Response('Service busy', { status: 503 })
      active++
      const signal = AbortSignal.any([
        controller.signal,
        request.signal,
        AbortSignal.timeout(60000),
      ])
      let released = false
      const done = () => {
        if (released) return
        released = true
        active--
        signal.removeEventListener('abort', abort)
      }
      let interrupt: ((reason: unknown) => void) | undefined
      let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
      let stream: ReadableStreamDefaultController<Uint8Array> | undefined
      const abort = () => {
        if (released) return
        done()
        interrupt?.(signal.reason)
        stream?.error(signal.reason)
        void reader?.cancel().catch(() => {})
      }
      signal.addEventListener('abort', abort, { once: true })
      try {
        const body = await uploadBytes(requestBody(request), signal)
        signal.throwIfAborted()
        // A host adapter may ignore AbortSignal. Release our caller immediately
        // on revocation and discard a response that arrives after the grant.
        const pending = Promise.withResolvers<Response>()
        interrupt = pending.reject
        const upstream = Promise.resolve().then(() => {
          signal.throwIfAborted()
          return serve(
            new LocalRequest(request.url, {
              method: request.method,
              headers: serviceHeaders(request.headers),
              body,
              signal,
              redirect: 'error',
              credentials: 'omit',
            }),
          )
        })
        void upstream.then((result) => {
          if (signal.aborted) void result.body?.cancel().catch(() => {})
          else pending.resolve(result)
        }, pending.reject)
        const response = await pending.promise
        interrupt = undefined
        if (signal.aborted) void response.body?.cancel().catch(() => {})
        signal.throwIfAborted()
        const init = {
          status: response.status,
          headers: serviceHeaders(response.headers),
        }
        if (!response.body) {
          done()
          return new Response(null, init)
        }
        reader = response.body.getReader()
        const data = new ReadableStream<Uint8Array>(
          {
            start(c) {
              stream = c
            },
            async pull(c) {
              try {
                const part = await reader!.read()
                if (released) return
                if (part.done) {
                  done()
                  c.close()
                } else c.enqueue(part.value)
              } catch (error) {
                done()
                c.error(error)
              }
            },
            cancel() {
              done()
              return reader!.cancel()
            },
          },
          { highWaterMark: 0 },
        )
        return new Response(data, init)
      } catch (error) {
        done()
        throw error
      }
    },
  }
}
