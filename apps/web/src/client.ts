import { decodeFrame, deliver, type Frame, type Patch } from './frames.ts'
import type {
  Provider,
  Action,
  Event,
  Listener,
  OpenOptions,
} from '../../../packages/session/src/index.ts'

// Browser transport. The launch capability lives only in this page's memory.

export function projectClient(
  token: string,
  request: typeof fetch = fetch,
): Provider {
  async function post(url: string, data: object, signal?: AbortSignal) {
    const response = await request(url, {
      method: 'POST',
      signal,
      headers: {
        authorization: 'Bearer ' + token,
        'content-type': 'application/json',
      },
      body: JSON.stringify(data),
      credentials: 'omit',
      redirect: 'error',
    })
    if (!response.ok) {
      const detail = await response.json().catch(() => ({}))
      throw Object.assign(
        new Error(
          typeof detail?.message === 'string' && detail.message
            ? detail.message
            : 'Connection refused (' + response.status + ')',
        ),
        { status: response.status },
      )
    }
    return response
  }

  async function open(options: OpenOptions, receive: Listener) {
    const { observe } = options
    const response = await post('/open', options)
    const { id, ready, frames } = await response.json()
    // Neither the caller's options nor the listener's ready event owns access.
    const readOnly = observe || ready.readOnly === true
    const rows = frames === 'rows-v1'
    let closed = false,
      awaitingExit = false,
      bytes = 0,
      sending = false

    let queue: Action[] = []
    const controller = new AbortController()
    let detaching: PromiseWithResolvers<void> | undefined
    function detach() {
      if (detaching) return detaching.promise
      if (closed) return Promise.resolve()
      // Bound the whole handoff, including a stalled send or final poll.
      // A timed-out send may already have reached the shell. Never replay it.
      const done = (detaching = Promise.withResolvers<void>())
      const timer = setTimeout(() => {
        const error = Error(
          sending || awaitingExit
            ? 'Detach timed out. Input delivery is unknown.'
            : 'Detach timed out.',
        )
        controller.abort()
        if (closed) done.reject(error)
        else fail(error)
      }, 5000)
      const clear = () => clearTimeout(timer)
      done.promise.then(clear, clear)
      if (!sending && !awaitingExit) void close()
      return done.promise
    }

    async function close() {
      if (closed) return
      closed = true
      queue = []
      try {
        // After a timeout, still try to release control on a fresh request.
        await post(
          '/detach',
          { id },
          controller.signal.aborted
            ? AbortSignal.timeout(5000)
            : controller.signal,
        )
        detaching?.resolve()
      } catch (error) {
        detaching?.reject(error)
      } finally {
        controller.abort()
      }
    }

    function fail(error: Error) {
      if (closed) return
      detaching?.reject(error)
      controller.abort()
      void close()
      receive({ type: 'error', message: error.message })
    }
    async function drain() {
      if (sending) return
      sending = true
      try {
        while (!closed && queue.length) {
          const events = queue
          queue = []
          bytes = 0
          const reply = await post('/send', { id, events }, controller.signal)
          // Fetch resolves at the headers. Unread bodies can exhaust Chromium's
          // resources during long sessions, even for these tiny replies.
          await reply.arrayBuffer()
        }
      } catch (error) {
        // The gateway removes the stream as it replies to the final /next.
        // Let that poll deliver the exit (or report a missing stream itself).
        if (error.status === 404) {
          awaitingExit = true
          queue = []
        } else fail(error)
      } finally {
        sending = false
        if (detaching && !awaitingExit) void close()
      }
    }

    function send(action: Action) {
      if (closed || detaching || awaitingExit || readOnly) return false
      // The next batch may wait for an earlier reply. Keep the action we sized.
      const m = { ...action }
      const size = new TextEncoder().encode(JSON.stringify(m)).length + 1
      if (size + bytes > 65000 || queue.length >= 128) {
        fail(new Error('Input queue full. Reconnect to continue.'))
        return false
      }
      queue.push(m)
      bytes += size
      void drain()
      return true
    }
    async function pump() {
      receive(ready)
      let previous: Frame | undefined
      while (!closed) {
        const poll = rows ? { id, base: previous?.sequence ?? 0 } : { id }
        const events: (Event | Patch)[] = await (
          await post('/next', poll, controller.signal)
        ).json()
        for (const event of events) {
          // A listener can detach while a batch is being delivered.
          if (closed) return
          if (event.type === 'rows') {
            if (!previous) throw Error('Missing base screen')
            if (event.base !== previous.sequence) {
              previous = undefined
              continue
            }
            previous = decodeFrame(previous, event)
            receive(deliver(previous))
            continue
          }
          if (rows && event.type === 'snapshot') {
            previous = event
            receive(deliver(event))
            continue
          }
          if (event.type === 'exit' || event.type === 'error') {
            // Revoke access before a final listener can send more input.
            closed = true
            queue = []
            controller.abort()
            if (event.type === 'error')
              detaching?.reject(new Error(event.message))
            else detaching?.resolve()
            receive(event)
            return
          }
          receive(event)
        }
      }
    }
    void pump().catch(fail)
    return { id, send, detach }
  }

  async function transcript(sessionId: string) {
    const value = await (await post('/transcript', { sessionId })).json()
    if (value.sessionId !== sessionId) throw Error('Unexpected transcript')
    return value.transcript
  }
  return {
    open,
    transcript,
    list: async () => (await post('/list', {})).json(),
  }
}
