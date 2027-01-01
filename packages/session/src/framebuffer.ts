// Optional, worker-only framebuffer device. No UI, display loop or lab assets.
import {
  BaseDisk,
  BTN_LEFT,
  checkSupport,
  createKernel,
  domCodeToLinux,
} from 'unkernel/web'
import { GUEST_BUILD } from '../../protocol/src/files.ts'
import { verifiedBytes } from './verified-bytes.ts'
import {
  coordinates,
  displayOptions,
  displaySize,
} from './framebuffer-options.ts'
import { openReviewDisk } from './review-disk.ts'
import type { ReviewDisk } from './review-disk-plan.ts'

export type { ReviewDisk }
export type DisplaySize = { width: number; height: number }
export type FramebufferOptions = {
  /** Installed kernel URL, relative to the calling module worker. */
  kernel?: string
  /** Optional trusted, verified, read-only image. No persistent cache. */
  disk?: ReviewDisk
  /** Install one host-selected file in /tmp before launching. Maximum 16 MiB. */
  file?: { name: string; url: string; sha256: string; executable?: boolean }
  /** Guest executable and literal arguments. */
  argv: string[]
  memoryMiB?: number
  size: DisplaySize
  signal?: AbortSignal
}
export interface Framebuffer {
  readonly stdin: WritableStream<Uint8Array | string>
  readonly stdout: ReadableStream<Uint8Array>
  readonly stderr: ReadableStream<Uint8Array>
  readonly ended: Promise<number | null>
  readonly inputReady: boolean
  /** Fresh RGBA bytes, or null until the program opens the framebuffer. */
  frame(): (DisplaySize & { data: Uint8ClampedArray }) | null
  /** The program must reopen /dev/fb0 to accept the new dimensions. */
  resize(size: DisplaySize): void
  key(code: string, down: boolean): void
  /** Absolute coordinates in [0,1] and optional primary button transition. */
  pointer(x: number, y: number, down?: boolean): void
  release(): void
  dispose(): Promise<void>
}

/** Start one offline Linux program inside a host-owned dedicated module worker.
 * Drain both byte streams. Dispose the display and terminate the worker when done.
 */
export async function openFramebuffer(
  options: FramebufferOptions,
): Promise<Framebuffer> {
  if (
    typeof document !== 'undefined' ||
    typeof location === 'undefined' ||
    typeof postMessage !== 'function'
  )
    throw Error('Run the graphics device in a dedicated browser worker')
  const {
    size,
    argv,
    memoryMiB,
    kernel: local,
    file,
    signal,
    disk,
  } = displayOptions(options, location.href)
  signal?.throwIfAborted()
  const support = await checkSupport()
  if (!support.ok) throw Error(support.problems.join(' '))
  const deadline = AbortSignal.timeout(90000)
  const pending = new AbortController()
  const loading = AbortSignal.any([
    pending.signal,
    deadline,
    ...(signal ? [signal] : []),
  ])
  const limits = { limit: 16 * 1024 * 1024, signal: loading }
  const [kernel, input] = await Promise.all([
    verifiedBytes(local, GUEST_BUILD, limits),
    file && verifiedBytes(file.url, file.sha256, limits),
  ]).catch((error) => {
    pending.abort()
    throw error
  })
  loading.throwIfAborted()
  // Unkernel leaves a caller's disk open. Close it on every exit, so neither
  // prefetches nor a guest waiting for a block outlive the display.
  const image = disk && openReviewDisk(disk, { cache: false }).base
  const halt = () => image?.close()
  loading.addEventListener('abort', halt, { once: true })
  const vm = await createKernel({
    kernel,
    distro: image && new BaseDisk(image),
    display: size,
    worker: false,
    memoryMiB,
    cpus: 1,
    signal: loading,
  })
    .catch((error) => {
      halt()
      loading.throwIfAborted()
      throw error
    })
    .finally(() => loading.removeEventListener('abort', halt))
  let closing: Promise<void> | undefined
  function dispose() {
    signal?.removeEventListener('abort', cancel)
    halt()
    return (closing ??= Promise.resolve().then(async () => {
      await vm.stop()
    }))
  }
  const cancel = () => {
    void dispose().catch(() => {})
  }
  signal?.addEventListener('abort', cancel, { once: true })
  function check() {
    if (closing) throw Error('Display disposed')
  }
  try {
    loading.throwIfAborted()
    if (file && input) {
      const result = await vm.exec(
        '/bin/sh',
        [
          '-ec',
          'umask 077; set -C; cat > "$1"; if test "$2" = yes; then chmod 700 "$1"; fi',
          'install',
          '/tmp/' + file.name,
          file.executable ? 'yes' : 'no',
        ],
        { input, signal: loading, maxBuffer: 4096 },
      )
      if (result.exitCode !== 0) throw Error('Could not install the Linux app')
    }
    loading.throwIfAborted()
    const program = await vm.spawn(argv[0]!, argv.slice(1), {
      pty: false,
      signal: loading,
    })
    loading.throwIfAborted()
    return {
      stdin: program.stdin,
      stdout: program.stdout,
      stderr: program.stderr,
      ended: program.ended.then((result) =>
        result.type === 'exit' ? result.code : null,
      ),
      get inputReady() {
        return !closing && !!vm.evdev?.keyboardOpen && !!vm.evdev.tabletOpen
      },
      frame() {
        check()
        return vm.frame()
      },
      resize(next) {
        check()
        vm.updateDisplaySize(displaySize(next))
      },
      key(code, down) {
        check()
        if (typeof code !== 'string' || typeof down !== 'boolean')
          throw Error('Invalid virtual key')
        const key = domCodeToLinux(code)
        if (key) vm.evdev?.key(key, down)
      },
      pointer(x, y, down) {
        check()
        coordinates(x, y)
        if (down !== undefined && typeof down !== 'boolean')
          throw Error('Invalid virtual pointer button')
        vm.evdev?.moveTo(x, y)
        if (down !== undefined) vm.evdev?.tabletButton(BTN_LEFT, down)
      },
      release() {
        if (!closing) vm.evdev?.releaseAll()
      },
      dispose,
    }
  } catch (error) {
    await dispose()
    loading.throwIfAborted()
    throw error
  }
}
