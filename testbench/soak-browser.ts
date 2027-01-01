// Diagnostic companion to the normal Playwright launch. All three modes use
// the same local pipe. The separate display option changes automatic
// attachment to service workers independently of the recording mode.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { isAbsolute, join } from 'node:path'
import { Readable, Writable } from 'node:stream'
import {
  chromium,
  type ConnectOverCDPTransport,
  type Page,
} from 'playwright-core'

type Mode = 'default' | 'bounded' | 'off'

export function inspector(mode: Mode, detachDisplays = false) {
  // A negative ID is reserved for our single extra command. Playwright
  // assigns positive request IDs. Forward all of its messages unchanged
  // unless the explicit bounded mode changes payload storage.
  let sessionId: string | undefined
  let disabled: PromiseWithResolvers<void> | undefined
  // Match the rewritten command and its acknowledgement on the page
  // actually issuing requests. Network events alone also occur by default.
  const enabling = new Map<string, number>()
  const bounded = new Set<string>()
  let observed = false
  return {
    send<
      T extends {
        id?: number
        sessionId?: string
        method?: string
        params?: object
      },
    >(message: T) {
      // A debugger can keep an unregistered service worker alive. Prepend
      // an exclusion to the caller's filter or the standard CDP default.
      if (detachDisplays && message.method === 'Target.setAutoAttach') {
        const params = message.params as
          { autoAttach?: boolean; filter?: object[] } | undefined
        if (params?.autoAttach)
          return {
            ...message,
            params: {
              ...params,
              filter: [
                { type: 'service_worker', exclude: true },
                ...(params.filter ?? [
                  { type: 'browser', exclude: true },
                  { type: 'tab', exclude: true },
                  {},
                ]),
              ],
            },
          }
      }
      if (message.method !== 'Network.enable') return message
      if (mode !== 'bounded') return message
      if (message.sessionId && message.id !== undefined) {
        enabling.set(message.sessionId, message.id)
        bounded.delete(message.sessionId)
      }
      return {
        ...message,
        params: {
          ...message.params,
          maxTotalBufferSize: 1024 * 1024,
          maxResourceBufferSize: 256 * 1024,
        },
      }
    },
    observe(event: object) {
      const message = event as {
        id?: number
        method?: string
        sessionId?: string
        error?: object
        result?: object
        params?: { response?: { url: string } }
      }
      if (
        message.sessionId &&
        message.id !== undefined &&
        enabling.get(message.sessionId) === message.id
      ) {
        enabling.delete(message.sessionId)
        if (!message.error && message.result) bounded.add(message.sessionId)
      }
      if (message.method === 'Network.responseReceived') {
        if (
          !sessionId &&
          message.params?.response &&
          URL.parse(message.params.response.url)?.pathname === '/list'
        )
          sessionId = message.sessionId
        if (message.sessionId === sessionId) observed = true
      }
      if (!disabled || message.id !== -1 || message.sessionId !== sessionId)
        return false
      if (message.error || !message.result)
        disabled.reject(Error('DevTools refused to stop recording'))
      else disabled.resolve()
      return true
    },
    async begin(write: (command: object) => void) {
      assert(sessionId, 'Missing initial network recording')
      if (mode === 'bounded')
        assert(
          bounded.has(sessionId),
          'Missing bounded recording acknowledgement',
        )
      if (mode !== 'off') {
        observed = false
        return
      }
      disabled = Promise.withResolvers<void>()
      const timer = setTimeout(
        () => disabled?.reject(Error('DevTools recording did not stop')),
        5000,
      )
      try {
        write({ id: -1, sessionId, method: 'Network.disable' })
        await disabled.promise
        observed = false
      } finally {
        clearTimeout(timer)
        disabled = undefined
      }
    },
    verify() {
      if (mode === 'bounded')
        assert(
          sessionId && bounded.has(sessionId),
          'Lost bounded recording acknowledgement',
        )
      assert.equal(
        observed,
        mode !== 'off',
        'Unexpected network recording state',
      )
    },
  }
}

// Count completed resources inside the page independently of DevTools.
// Keep only totals. This observer never reads response bodies or headers.
export function countResponses(page: Page) {
  return page.evaluateHandle(() => {
    const counts = { send: 0, next: 0, list: 0, encodedBytes: 0 }
    function update(entries: PerformanceEntry[]) {
      for (const entry of entries) {
        const path = new URL(entry.name).pathname
        if (path === '/send') counts.send++
        else if (path === '/next') counts.next++
        else if (path === '/list') counts.list++
        else continue
        counts.encodedBytes += (
          entry as PerformanceResourceTiming
        ).encodedBodySize
      }
    }
    const observer = new PerformanceObserver((list) =>
      update(list.getEntries()),
    )
    observer.observe({ type: 'resource' })
    return () => {
      update(observer.takeRecords())
      observer.disconnect()
      return counts
    }
  })
}

// Chromium delimits UTF-8 messages with NUL. Keep only the unfinished
// suffix between reads. Never include a protocol message in diagnostics.
export function messages(receive: (message: object) => void) {
  let pending = ''
  return (chunk: string) => {
    const parts = (pending + chunk).split('\0')
    pending = parts.pop()!
    for (const frame of parts) {
      let message
      try {
        message = JSON.parse(frame)
      } catch {
        throw Error('Invalid browser message')
      }
      receive(message)
    }
  }
}

export async function diagnosticBrowser(
  mode: Mode,
  directory: string,
  env: Record<string, string>,
  displays?: 'attached' | 'detached',
) {
  const executable = process.env.CHROME
  assert(
    executable && isAbsolute(executable),
    'Set CHROME to the absolute path of the test Chromium executable',
  )
  const child = spawn(
    executable,
    [
      '--headless',
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-sync',
      '--no-default-browser-check',
      '--no-first-run',
      '--disable-dev-shm-usage',
      '--disable-extensions',
      '--no-proxy-server',
      '--remote-debugging-pipe',
      displays
        ? '--host-resolver-rules=MAP *.localhost 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost'
        : '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
      '--user-data-dir=' + join(directory, 'profile'),
      'about:blank',
    ],
    { env, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] },
  )
  const [, , , input, output] = child.stdio
  assert(input instanceof Writable && output instanceof Readable)
  const monitor = inspector(mode, displays === 'detached')
  const closed = Promise.withResolvers<void>()
  const stop = () => input.end()
  const write = (message: object) => input.write(JSON.stringify(message) + '\0')
  const transport: ConnectOverCDPTransport = {
    send(message) {
      write(monitor.send(message))
    },
    close: stop,
  }
  const receive = messages((message) => {
    if (!monitor.observe(message)) transport.onmessage?.(message)
  })
  input.on('error', () => child.kill())
  output.on('error', stop)
  output.setEncoding('utf8').on('data', (text: string) => {
    try {
      receive(text)
    } catch {
      stop()
    }
  })
  child.once('error', stop)
  child.once('close', () => {
    closed.resolve()
    transport.onclose?.('Test Chromium closed')
  })
  async function close() {
    stop()
    const timer = setTimeout(() => child.kill(), 5000)
    try {
      await closed.promise
    } finally {
      clearTimeout(timer)
    }
  }
  try {
    const browser = await chromium.connectOverCDP(transport, {
      isLocal: true,
      timeout: 10000,
    })
    return {
      browser,
      close,
      begin: () => monitor.begin(write),
      verify: monitor.verify,
    }
  } catch {
    await close()
    throw Error('Could not start the diagnostic Chromium')
  }
}
