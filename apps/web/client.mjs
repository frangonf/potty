// Browser transport. The launch capability lives only in this page's memory.
export function projectClient(token, request = fetch) {
  async function post(url, data) {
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
      throw new Error(
        detail.message || 'Connection refused (' + response.status + ')',
      )
    }
    return response
  }
  async function open(options, receive) {
    const response = await post('/open', options)
    const id = response.headers.get('x-potty-channel')
    const reader = response.body.getReader(),
      decoder = new TextDecoder()
    let closed = false,
      pending = '',
      queue = [],
      bytes = 0,
      sending = false
    async function detach() {
      if (closed) return
      closed = true
      try {
        await post('/detach', { id })
      } finally {
        await reader.cancel()
      }
    }
    function fail(error) {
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
        fail(error)
      } finally {
        sending = false
      }
    }
    function send(m) {
      if (closed || options.observe) return false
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
      while (!closed) {
        const { value, done } = await reader.read()
        if (closed) return
        if (done) throw new Error('Terminal connection closed')
        pending += decoder.decode(value, { stream: true })
        let i
        while ((i = pending.indexOf('\n')) >= 0) {
          const event = JSON.parse(pending.slice(0, i))
          pending = pending.slice(i + 1)
          receive(event)
          if (event.type === 'exit' || event.type === 'error') {
            closed = true
            await reader.cancel()
            return
          }
        }
        if (pending.length > 9 * 1024 * 1024) throw new Error('Frame too large')
      }
    }
    void pump().catch(fail)
    return { id, send, detach }
  }
  return { open, list: async () => (await post('/list', {})).json() }
}
