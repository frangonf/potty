import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'

export async function launchWindow(
  url: string,
  binary: string = fileURLToPath(
    new URL('./dist/potty-window', import.meta.url),
  ),
) {
  const child = spawn(binary, [], { stdio: ['pipe', 'ignore', 'inherit'] })
  child.stdin.on('error', () => {})
  child.stdin.end(url + '\n')
  const close = () => child.kill()
  process.once('SIGINT', close)
  process.once('SIGTERM', close)
  try {
    const [code] = await once(child, 'close')
    if (code !== 0) throw new Error('Desktop window closed unexpectedly')
  } catch (error) {
    if (error.code === 'ENOENT')
      throw new Error('Install the desktop build or run pnpm build:desktop.')
    throw error
  } finally {
    process.off('SIGINT', close)
    process.off('SIGTERM', close)
  }
}
