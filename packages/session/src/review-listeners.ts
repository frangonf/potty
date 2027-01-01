import { createAppServer } from './app.ts'
import type { PortRequest } from './review-types.ts'

type Linux = {
  exec(
    file: string,
    args: string[],
    options: { maxBuffer: number; signal: AbortSignal },
  ): Promise<{ exitCode: number | null; stdout: string }>
  fetch(url: string, options: RequestInit): Promise<Response>
}

// Linux shows IPv4 in host byte order. The pinned ARM64 guest and the
// runtime's connector use IPv4 loopback. Never probe a range of ports.
const limit = 128 * 1024
export function parseListeners(text: string) {
  if (text.length > limit) throw Error('Guest socket list too large')
  const ports = new Set<number>()
  for (const line of text.split('\n')) {
    const match =
      /^\s*\d+:\s+(?:0100007F|00000000):([0-9A-F]{4})\s+00000000:0000\s+0A\s/.exec(
        line,
      )
    if (!match) continue
    const port = Number.parseInt(match[1]!, 16)
    if (port >= 1024) ports.add(port)
    if (ports.size > 128) throw Error('Too many listening guest ports')
  }
  return [...ports].sort((a, b) => a - b)
}

export function guestListeners(vm: Linux, managed: number[]) {
  let closed = false
  const views = new Map<number, { port: number; close(): void }>()
  let reading: Promise<number[]> | undefined
  async function inspect() {
    const result = await vm.exec('/bin/cat', ['/proc/net/tcp'], {
      maxBuffer: limit,
      signal: AbortSignal.timeout(3000),
    })
    if (closed || result.exitCode !== 0)
      throw Error('Could not inspect guest sockets')
    return parseListeners(result.stdout)
  }
  async function listPorts() {
    if (closed) throw Error('Guest unavailable')
    return (reading ??= inspect().finally(() => {
      reading = undefined
    }))
  }
  function releasePort(key: number) {
    views.get(key)?.close()
  }
  async function servePort(
    key: number,
    { port, channel, expiresAt }: PortRequest,
  ) {
    const duration = expiresAt - Date.now()
    if (
      closed ||
      !Number.isSafeInteger(key) ||
      key < 1 ||
      views.has(key) ||
      !Number.isInteger(port) ||
      port < 1024 ||
      port > 65535 ||
      !Number.isSafeInteger(expiresAt) ||
      duration < 1 ||
      duration > 300000 ||
      views.size >= 4 ||
      managed.includes(port) ||
      [...views.values()].some((view) => view.port === port)
    ) {
      channel.close()
      throw Error('Unavailable guest port')
    }
    function check() {
      if (views.get(key) !== grant || Date.now() >= expiresAt)
        throw Error('Guest port grant ended')
    }
    const server = createAppServer(async (path, init) => {
      check()
      if (
        !['GET', 'HEAD'].includes(init.method!) ||
        init.body ||
        path.startsWith('//') ||
        path.includes('\\') ||
        /[\x00-\x20#]/.test(path)
      )
        throw Error('Temporary views accept guest-local GET and HEAD only')
      return vm.fetch('http://localhost:' + port + path, init)
    })
    const grant = {
      port,
      close() {
        if (views.get(key) !== grant) return
        views.delete(key)
        clearTimeout(timer)
        server.cancelAll()
        channel.close()
      },
    }
    const timer = setTimeout(grant.close, duration)
    views.set(key, grant)
    try {
      const current = await listPorts()
      check()
      if (!current.includes(port)) throw Error('Guest port is not listening')
      server.serve(channel)
    } catch (error) {
      grant.close()
      throw error
    }
  }
  return {
    listPorts,
    servePort,
    releasePort,
    dispose() {
      closed = true
      for (const entry of views.values()) entry.close()
    },
  }
}
