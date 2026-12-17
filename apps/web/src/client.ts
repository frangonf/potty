import type {
  Action,
  Event,
  Listener,
  OpenOptions,
} from '../../../packages/session/index.mjs'

// Browser transport. The launch capability lives only in this page's memory.

export const projectClient: typeof import('../../../packages/session/index.mjs').projectClient =
  function (token, request = fetch) {
    async function post(url: string, data: object) {
      const response = await request(url, {
        method: 'POST',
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
            detail.message || 'Connection refused (' + response.status + ')',
          ),
          { status: response.status },
        )
      }
      return response
    }

    async function open(options: OpenOptions, receive: Listener) {
      const response = await post('/open', options)
      const { id, ready } = await response.json()
      let closed = false,
        inputClosed = false,
        bytes = 0,
        sending = false

      let queue: Action[] = []
      async function detach() {
        if (closed) return
        closed = true
        await post('/detach', { id })
      }

      function fail(error: Error) {
        if (closed) return
        receive({ type: 'error', message: error.message })
        void detach().catch(() => {})
      }
      async function drain() {
        if (sending) return
        sending = true
        try {
          while (!closed && queue.length) {
            const events = queue
            queue = []
            bytes = 0
            await post('/send', { id, events })
          }
        } catch (error) {
          // The gateway removes the stream as it replies to the final /next.
          // Let that poll deliver the exit (or report a missing stream itself).
          if (error.status === 404) {
            inputClosed = true
            queue = []
          } else fail(error)
        } finally {
          sending = false
        }
      }

      function send(m: Action) {
        if (closed || inputClosed || options.observe) return false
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
        while (!closed) {
          const events: Event[] = await (await post('/next', { id })).json()
          if (closed) return
          for (const event of events) {
            receive(event)
            if (event.type === 'exit' || event.type === 'error') {
              closed = true
              return
            }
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
