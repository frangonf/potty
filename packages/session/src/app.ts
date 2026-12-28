import type { KernelHandle } from 'unkernel/web'

type App = { argv: string[]; port: number }
type Machine = Pick<KernelHandle, 'exec' | 'fetch'>

const DIR = '/tmp/potty-app'
export const APP_LOG = '/tmp/potty-app.log'
const MAX_ACTIVE = 16
const MAX_WAITING = 256
const MAX_BODY = 8 * 1024 * 1024
const IDLE = 60000

/** Unpack a verified bundle and wait for its server to answer on guest loopback. */
export async function startApp(
  vm: Machine,
  bundle: Uint8Array,
  { argv, port }: App,
) {
  const unpack = await vm.exec(
    '/bin/sh',
    ['-c', `mkdir -p ${DIR} && tar xzf - -C ${DIR}`],
    { input: bundle },
  )
  if (unpack.exitCode !== 0) throw Error('Cannot unpack the app bundle')
  // Restoring a checkpoint resets exec sessions. Give the server its own.
  const start = await vm.exec(
    '/bin/sh',
    [
      '-c',
      `cd ${DIR} && PORT=${port} setsid "$@" >${APP_LOG} 2>&1 </dev/null & echo $!`,
      'app',
      ...argv,
    ],
    {},
  )
  const pid = String(Number(start.stdout))
  const deadline = performance.now() + IDLE
  for (;;) {
    try {
      const response = await vm.fetch(`http://localhost:${port}/`, {
        signal: AbortSignal.timeout(5000),
      })
      await response.body?.cancel()
      return
    } catch {}
    const alive = await vm.exec('/bin/sh', ['-c', `kill -0 ${pid}`])
    if (alive.exitCode !== 0 || performance.now() > deadline) {
      const log = await vm.exec('/bin/sh', ['-c', `tail -c 2000 ${APP_LOG}`])
      throw Error('The app did not start. ' + log.stdout.trim())
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

type AppRequest = {
  path: string
  method: string
  headers: [string, string][]
  body: ArrayBuffer | null
}
function parse(value: unknown): AppRequest {
  const { path, method, headers, body } = (value ?? {}) as AppRequest
  if (
    typeof path !== 'string' ||
    !path.startsWith('/') ||
    typeof method !== 'string' ||
    !Array.isArray(headers) ||
    (body !== null && !(body instanceof ArrayBuffer))
  )
    throw Error('Invalid preview request')
  if (body && body.byteLength > MAX_BODY)
    throw Error('Request body exceeds 8 MiB')
  return { path, method, headers, body }
}

/**
 * Answer the HTTP requests of one untrusted preview. Each message carries its
 * own reply port, which receives the status and headers, then one body chunk
 * per 'pull'. The preview chooses a path. It cannot choose a host or port.
 */
export function serveApp(
  port: MessagePort,
  send: (path: string, init: RequestInit) => Promise<Response>,
  idle = IDLE,
) {
  const waiting: (() => void)[] = []
  let active = 0

  async function answer(data: unknown, reply: MessagePort) {
    const controller = new AbortController()
    const { signal } = controller
    let pulls = 0
    let wake: (() => void) | undefined
    const cancel = () => {
      controller.abort()
      wake?.()
    }
    reply.onmessage = (event) => {
      if (event.data === 'cancel') return cancel()
      pulls++
      wake?.()
    }
    async function pulled() {
      // Nothing reports a service worker that died. It just stops pulling.
      const timer = setTimeout(cancel, idle)
      while (!pulls && !signal.aborted)
        await new Promise<void>((resolve) => (wake = resolve))
      clearTimeout(timer)
      signal.throwIfAborted()
      pulls--
    }
    if (active < MAX_ACTIVE) active++
    else await new Promise<void>((resolve) => waiting.push(resolve))
    try {
      signal.throwIfAborted()
      const { path, method, headers, body } = parse(data)
      const response = await send(path, { method, headers, body, signal })
      reply.postMessage({
        status: response.status,
        headers: [...response.headers],
      })
      const reader = response.body?.getReader()
      for (;;) {
        await pulled()
        const part = await reader?.read()
        if (!part || part.done) break
        // Copy out of the larger receive buffer before transferring.
        const chunk = part.value.slice()
        reply.postMessage({ chunk }, [chunk.buffer])
      }
      reply.postMessage({ done: true })
    } catch (error) {
      if (!signal.aborted) reply.postMessage({ error: error.message })
    } finally {
      controller.abort()
      reply.close()
      const next = waiting.shift()
      if (next) next()
      else active--
    }
  }
  port.onmessage = ({ data, ports }) => {
    const reply = ports[0]
    if (!reply) return
    if (waiting.length < MAX_WAITING) return void answer(data, reply)
    reply.postMessage({ error: 'Too many preview requests' })
    reply.close()
  }
}
