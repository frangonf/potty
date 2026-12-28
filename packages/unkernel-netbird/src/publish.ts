import type { GuestSocket } from 'unkernel/web'

import type { Socket } from '@potty/netbird'

type Incoming = Socket & {
  /** Acknowledge a stream only after its guest destination accepts. */
  connected?(): Promise<void>
}

// The only destination is kwtty CONNECT to the Linux guest's loopback.
// Neither the remote peer nor the guest can supply a host destination.

export async function publishGuest(
  peer: {
    listen(
      port: number,
    ): Promise<{ accept(): Promise<Incoming>; close(): Promise<void> }>
  },
  vm: {
    connect(
      port: number,
      options: { signal: AbortSignal; timeout: number },
    ): Promise<GuestSocket>
  },
  { port, guestPort }: { port: number; guestPort: number },
): Promise<{ close(): Promise<void>; closed: Promise<void> }> {
  if (
    ![port, guestPort].every((n) => Number.isInteger(n) && n >= 1 && n <= 65535)
  )
    throw Error('Invalid TCP port')
  const listener = await peer.listen(port)

  const active: Set<() => void> = new Set()

  let stopped: Promise<void> | undefined

  async function serve(socket: Incoming) {
    const controller = new AbortController()

    let guest: GuestSocket | undefined

    let timer: ReturnType<typeof setTimeout> | undefined
    let done = false,
      draining = false
    function close() {
      if (done) return
      done = true
      active.delete(close)
      clearTimeout(timer)
      controller.abort()
      socket.close()
      void guest?.close().catch(() => {})
    }
    function activity() {
      clearTimeout(timer)
      if (!done && !draining) timer = setTimeout(close, 60000)
    }
    active.add(close)
    try {
      const linux = (guest = await vm.connect(guestPort, {
        signal: controller.signal,
        timeout: 10000,
      }))
      if (done) return await linux.close()
      activity()
      if (socket.connected) await socket.connected()
      if (done) return
      const writer = linux.writable.getWriter()
      async function receive() {
        for (;;) {
          const chunk = await socket.read()
          if (!chunk) return writer.close()
          activity()
          await writer.write(chunk)
        }
      }
      async function send() {
        for await (const chunk of linux.readable) {
          activity()
          await socket.write(chunk)
        }
        // The last bytes can take longer than the idle limit on a slow link.
        // end() rejects if the peer disappears.
        draining = true
        clearTimeout(timer)
        await socket.end()
        draining = false
        activity()
      }
      await Promise.all([send(), receive()])
    } catch {
      // Refused or reset connections are local to this stream.
    } finally {
      close()
    }
  }
  async function accept() {
    try {
      while (!stopped) {
        const socket = await listener.accept()
        if (stopped || active.size >= 16) socket.close()
        else void serve(socket)
      }
    } catch (error) {
      if (!stopped) throw error
    } finally {
      await close()
    }
  }

  function close(): Promise<void> {
    if (!stopped) {
      stopped = listener.close()
      for (const stop of active) stop()
    }
    return stopped
  }
  const closed = accept()
  // Hosts can observe an unexpected listener failure through closed.
  closed.catch(() => {})
  return { close, closed }
}
