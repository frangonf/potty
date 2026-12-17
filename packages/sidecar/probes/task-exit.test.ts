import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import host from '../../../dist/runtime/packages/sidecar/host.cjs'
import type { HostEvent, Manager } from '../src/types.ts'

test(
  'short tasks preserve their status during concurrent PTY resizes',
  { timeout: 30000 },
  async (t) => {
    const root = mkdtempSync('/tmp/pt-exit-')
    const manager: Manager = host.connectProject(
      host.projectBinding(root, { stateRoot: join(root, 'state') }),
      { cleanOnly: true, tasks: true },
    )
    t.after(async () => {
      await manager.close()
      rmSync(root, { recursive: true, force: true })
    })
    for (let i = 0; i < 12; i++) {
      // A program can close its terminal before its exit status reaches the worker.
      const command =
        i % 2
          ? 'echo done; exit 7'
          : // Linux hangs up the session leader when the master closes.
            "trap '' HUP; echo done; exec </dev/null >/dev/null 2>&1; sleep 0.1; exit 7"
      const ended =
        Promise.withResolvers<Extract<HostEvent, { type: 'exit' }>>()
      const channel = await manager.open(
        (event) => {
          if (event.type === 'exit') ended.resolve(event)
          else if (event.type === 'error' || event.type === 'closed')
            ended.reject(Error(event.message || event.type))
        },
        undefined,
        { mode: 'clean' },
        { argv: ['/bin/sh', '-c', command], capture: true },
      )
      let cols = 80
      const resize = () => {
        cols = cols === 80 ? 81 : 80
        channel.send({ type: 'resize', cols, rows: 24 })
      }
      const timer = setInterval(resize, 2)
      try {
        resize()
        const result = await ended.promise
        assert.ok(!result.signal, `task ${i} received signal ${result.signal}`)
        assert.equal(
          result.exitCode,
          7,
          `task ${i}: ${result.message || 'unexpected exit'}`,
        )
        const latest = (await manager.overview()).history?.[0]
        assert.equal(latest?.exitCode, 7)
        assert.match(
          (await manager.transcript(result.sessionId))?.text ?? '',
          /done/,
        )
      } finally {
        clearInterval(timer)
      }
    }
  },
)
