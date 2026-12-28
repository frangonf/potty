import {
  MAX_RECIPE_BYTES,
  recipeArgv,
} from '../../../packages/protocol/src/files.ts'
import type { Files } from '@cloudflare/sandbox'

export async function readBounded(
  stream: ReadableStream<Uint8Array> | null,
  limit: number,
) {
  if (!stream) throw Error('Missing stream')
  const reader = stream.getReader()
  const bytes = new Uint8Array(limit)
  let length = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) return bytes.slice(0, length)
      // The code survives the Durable Object call and matches the browser guest.
      if (length + value.length > limit)
        throw Object.assign(Error('Size limit exceeded'), { code: 'ENOBUFS' })
      bytes.set(value, length)
      length += value.length
    }
  } finally {
    void reader.cancel().catch(() => {})
  }
}

// Invoked exactly once by a fresh Durable Object. The operator's secret,
// recorded output and expected file are never arguments to this function.
export async function execute(
  container: Container,
  files: Pick<Files, 'writeFile'>,
  script: Uint8Array,
  input: Uint8Array,
  signal = AbortSignal.timeout(15000),
) {
  const image = container.images.filter
  if (!image || container.running) throw Error('Expected fresh filter sandbox')
  async function run() {
    signal.throwIfAborted()
    container.start({ image, enableInternet: false })
    await files.writeFile('/work/filter.sh', script, { signal })
    await files.writeFile('/work/input.txt', input, { signal })
    const lock = await container.exec(
      ['/bin/busybox', 'chmod', '0444', '/work/filter.sh', '/work/input.txt'],
      { signal, stdout: 'ignore', stderr: 'ignore' },
    )
    if ((await lock.exitCode) !== 0) throw Error('Could not protect inputs')
    const process = await container.exec(recipeArgv('filter'), {
      cwd: '/work',
      env: { LC_ALL: 'C' },
      user: '65534:65534',
      signal,
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const [exitCode, stdout] = await Promise.all([
      process.exitCode,
      readBounded(process.stdout, MAX_RECIPE_BYTES),
      readBounded(process.stderr, MAX_RECIPE_BYTES),
    ])
    signal.throwIfAborted()
    if (!Number.isInteger(exitCode) || exitCode < 0 || exitCode > 255)
      throw Error('Missing normal exit')
    return { exitCode, stdout }
  }
  // An exited command can leave pipes open in a descendant. Bound the
  // entire operation, including staging and draining both streams.
  const deadline = Promise.withResolvers<never>()
  const abort = () => deadline.reject(signal.reason)
  signal.addEventListener('abort', abort, { once: true })
  try {
    return await Promise.race([run(), deadline.promise])
  } finally {
    signal.removeEventListener('abort', abort)
    await container.destroy()
  }
}
