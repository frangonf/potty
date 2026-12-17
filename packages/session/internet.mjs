/** @import { NetBackend } from 'unkernel/web' */

// One WebSocket per TLS connection. The guest negotiates TLS with the
// destination. The host resolves approved names for TLS and ICMP.
/**
 * @param {string[]} hosts
 * @param {typeof fetch} [request]
 * @returns {NetBackend}
 */
export function internetBackend(hosts, request = fetch) {
  const addresses = new Map(
    hosts.map((host, i) => [host, '198.18.0.' + (i + 1)]),
  )
  const names = new Map(Array.from(addresses, ([name, ip]) => [ip, name]))
  /** @type {Set<() => void>} */
  const active = new Set()
  return {
    async lookup(name) {
      const ip = addresses.get(name.toLowerCase().replace(/\.$/, ''))
      if (!ip)
        throw Object.assign(Error('Unknown domain'), { code: 'ENOTFOUND' })
      return [ip]
    },
    // Unkernel supplies the synthetic destination and constructs the guest
    // echo reply itself. Do not send guest packets or numeric IPs to the host.
    async ping(ip, timeoutMs) {
      const name = names.get(ip)
      if (!name) return false
      const controller = new AbortController()
      const abort = () => controller.abort()
      active.add(abort)
      const timer = setTimeout(abort, timeoutMs)
      try {
        const result = await request('/internet/ping', {
          method: 'POST',
          headers: { 'X-Potty-Ping': name },
          credentials: 'omit',
          mode: 'same-origin',
          redirect: 'error',
          cache: 'no-store',
          signal: controller.signal,
        })
        return result.status === 204 && !controller.signal.aborted
      } catch {
        return false
      } finally {
        clearTimeout(timer)
        active.delete(abort)
      }
    },
    connect(addr, events) {
      if (addr.port !== 443 || !addresses.has(addr.host))
        throw Error('Unsupported destination')
      const socket = new WebSocket('/internet')
      socket.binaryType = 'arraybuffer'
      let stopped = false,
        paused = false,
        buffered = 0
      /** @type {ReturnType<typeof setInterval> | undefined} */
      let timer
      /** @type {(() => void)[]} */
      const queue = []
      function destroy() {
        if (stopped) return
        stopped = true
        active.delete(destroy)
        clearInterval(timer)
        socket.close()
      }
      function fail() {
        if (stopped) return
        destroy()
        events.onClose(Error('Host connection closed'))
      }
      active.add(destroy)
      socket.onopen = () => {
        if (!stopped) events.onConnect()
      }
      socket.onclose = (e) => {
        if (stopped) return
        if (e.code !== 1000) return fail()
        const finish = () => {
          destroy()
          events.onEnd()
          events.onClose(null)
        }
        if (paused) queue.push(finish)
        else finish()
      }
      socket.onerror = fail
      socket.onmessage = ({ data }) => {
        if (stopped) return
        if (!(data instanceof ArrayBuffer)) return fail()
        buffered += data.byteLength
        if (buffered > 4 * 1024 * 1024) return fail()
        function deliver() {
          buffered -= data.byteLength
          events.onData(new Uint8Array(data))
        }
        if (paused) queue.push(deliver)
        else deliver()
      }
      return {
        write(bytes) {
          if (stopped) return
          if (
            socket.readyState !== WebSocket.OPEN ||
            socket.bufferedAmount + bytes.length > 2 * 1024 * 1024
          )
            return fail()
          socket.send(/** @type {Uint8Array<ArrayBuffer>} */ (bytes))
          if (!timer)
            timer = setInterval(() => {
              if (!socket.bufferedAmount) {
                clearInterval(timer)
                timer = undefined
                if (!stopped) events.onDrain()
              }
            }, 20)
        },
        end() {
          if (!stopped && socket.readyState === WebSocket.OPEN)
            socket.send('fin')
        },
        destroy,
        pause() {
          paused = true
        },
        resume() {
          paused = false
          while (!paused && !stopped && queue.length) queue.shift()?.()
        },
        get buffered() {
          return socket.bufferedAmount
        },
      }
    },
    close() {
      for (const destroy of active) destroy()
    },
  }
}
