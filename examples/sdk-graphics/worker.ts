import { openFramebuffer } from '@potty/session/experimental/graphics'

declare const PROGRAM_SHA256: string
const life = new AbortController()
let opening: ReturnType<typeof openFramebuffer> | undefined

async function stop(error?: unknown) {
  if (life.signal.aborted) return
  life.abort()
  try {
    const guest = await opening?.catch(() => undefined)
    await guest?.dispose()
  } catch (reason) {
    error = reason
  }
  postMessage({
    type: 'closed',
    error:
      error instanceof Error
        ? error.message
        : error
          ? 'Display failed'
          : undefined,
  })
}

async function run(canvas: OffscreenCanvas) {
  const context = canvas.getContext('2d')
  if (!context) throw Error('Canvas unavailable')
  const { width, height } = canvas
  const pixels = context.createImageData(width, height)
  opening = openFramebuffer({
    kernel: './potty/unkernel.wasm',
    size: { width, height },
    file: {
      name: 'studio',
      url: './studio',
      sha256: PROGRAM_SHA256,
      executable: true,
    },
    argv: ['/tmp/studio', 'mosaic'],
    signal: life.signal,
  })
  const guest = await opening
  life.signal.throwIfAborted()
  const input = guest.stdin.getWriter()
  let first = true
  // Each action is a complete press and release. No held input survives
  // a focus change and no host keyboard shortcuts reach the guest.
  onmessage = ({ data }) => {
    if (life.signal.aborted) return
    if (data === 'stop') return void stop()
    try {
      if (typeof data === 'string') {
        guest.key(data, true)
        guest.key(data, false)
      } else {
        guest.pointer(data.x, data.y, true)
        guest.pointer(data.x, data.y, false)
      }
    } catch (error) {
      void stop(error)
    }
  }
  // This specific guest emits "f" when its frame is stable and waits for
  // "n" before drawing again. Keep pixels and acknowledgements in the worker.
  const draw = guest.stdout.pipeTo(
    new WritableStream({
      async write(bytes: Uint8Array) {
        if (bytes.length !== 1 || bytes[0] !== 0x66)
          throw Error('Unexpected Mosaic frame notification')
        const frame = guest.frame()
        if (!frame || !guest.inputReady) throw Error('Missing Linux devices')
        pixels.data.set(frame.data)
        context.putImageData(pixels, 0, 0)
        if (first) {
          first = false
          postMessage({ type: 'ready' })
        }
        await input.write('n')
      },
    }),
  )
  const drain = guest.stderr.pipeTo(new WritableStream())
  await Promise.all([guest.ended, draw, drain])
  await stop(Error('Mosaic exited'))
}

onmessage = ({ data }) => {
  if (data === 'stop') return void stop()
  if (!opening && data instanceof OffscreenCanvas) void run(data).catch(stop)
}
