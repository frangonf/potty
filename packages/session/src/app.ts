import type { KernelHandle } from 'unkernel/web'
import {
  BODY_BUDGET,
  IDLE,
  MAX_ACTIVE,
  MAX_BODY,
  MAX_WAITING,
} from './app-limits.ts'

type App = { argv: string[]; port: number }
type Machine = Pick<KernelHandle, 'exec' | 'fetch'>

const DIR = '/tmp/potty-app'
export const APP_LOG = '/tmp/potty-app.log'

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

// Providers may reject with any value. Keep the legacy wire shape and
// never let a missing message turn a failure into a successful EOF.
function failureMessage(reason: unknown): string {
  try {
    if (reason instanceof Error) {
      const { message } = reason
      if (typeof message === 'string' && message) return message
    }
  } catch {
    // Even reading a custom provider error's properties can throw.
  }
  return 'Application request failed'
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

/** All preview ports for one guest share its queue and request body budget. */
export function createAppServer(
  send: (path: string, init: RequestInit) => Promise<Response>,
  idle = IDLE,
) {
  const waiting = new Set<() => void>()
  const pending = new Set<(error: string) => void>()
  let buffered = 0
  let generation = 0

  function answer(
    { path, method, headers, body }: AppRequest,
    reply: MessagePort,
  ) {
    const bytes = body?.byteLength ?? 0
    if (buffered + bytes > BODY_BUDGET)
      throw Error('Preview body budget exceeded')
    if (waiting.size >= MAX_WAITING) throw Error('Too many preview requests')
    buffered += bytes
    const controller = new AbortController()
    const { signal } = controller
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
    let timer: ReturnType<typeof setTimeout>
    function deadline() {
      clearTimeout(timer)
      timer = setTimeout(() => end('Preview request timed out'), idle)
    }
    function end(error?: string) {
      if (!pending.delete(end)) return
      clearTimeout(timer)
      buffered -= bytes
      controller.abort()
      if (error) void reader?.cancel().catch(() => {})
      reply.postMessage(error ? { error } : { done: true })
      reply.close()
      // Only a running request frees a slot for another one.
      if (!waiting.delete(start)) waiting.values().next().value?.()
    }

    // One pull authorizes one read. Missing headers, a silent page and a
    // blocked read each have their own deadline, even if fetch ignores abort.
    let canPull = false
    reply.onmessage = async ({ data }) => {
      if (data === 'cancel') return end('Preview request cancelled')
      if (data !== 'pull' || !canPull || signal.aborted) return
      canPull = false
      deadline()
      try {
        const part = await reader?.read()
        if (signal.aborted) return
        if (!part || part.done) return end()
        // Copy out of the larger receive buffer before transferring.
        const chunk = part.value.slice()
        reply.postMessage({ chunk }, [chunk.buffer])
        canPull = true
        deadline()
      } catch (error) {
        end(failureMessage(error))
      }
    }
    async function start() {
      waiting.delete(start)
      deadline()
      try {
        const response = await send(path, { method, headers, body, signal })
        if (signal.aborted) return await response.body?.cancel()
        reader = response.body?.getReader()
        reply.postMessage({
          status: response.status,
          headers: [...response.headers],
        })
        canPull = true
        deadline()
      } catch (error) {
        end(failureMessage(error))
      }
    }
    pending.add(end)
    if (pending.size <= MAX_ACTIVE) void start()
    else {
      waiting.add(start)
      deadline()
    }
  }

  return {
    serve(port: MessagePort) {
      const issued = generation
      port.onmessage = ({ data, ports }) => {
        const reply = ports[0]
        if (!reply) return
        try {
          // A service worker may still be buffering an upload at reset.
          // Its old port must never send a write to the restored database.
          if (issued !== generation) throw Error('The guest was reset')
          answer(parse(data), reply)
        } catch (error) {
          reply.postMessage({ error: failureMessage(error) })
          reply.close()
        }
      }
    },
    cancelAll() {
      generation++
      // Clear the queue first so releasing a slot cannot dispatch an old write.
      waiting.clear()
      for (const end of pending) end('The guest was reset')
    },
  }
}
