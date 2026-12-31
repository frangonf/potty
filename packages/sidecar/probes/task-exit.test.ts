import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import host from '../../../dist/runtime/packages/sidecar/host.cjs'
import { resizePty } from '../../../dist/runtime/packages/sidecar/worker.mjs'
import type { HostEvent, Manager } from '../src/types.ts'

test('host resize forwards the complete device-pixel extent to node-pty', () => {
  const calls: unknown[] = []
  const pty = {
    resize(...args: unknown[]) {
      calls.push(args)
    },
  }
  const grid = { cols: 80, rows: 24 }
  resizePty(pty, grid)
  resizePty(pty, grid, { width: 880, height: 504 })
  assert.deepEqual(calls, [
    [80, 24],
    [80, 24, { width: 880, height: 504 }],
  ])
})

test('only closed PTY resize errors defer to the pending exit status', () => {
  const size = { cols: 81, rows: 24 }
  const resize = (message: string) =>
    resizePty(
      {
        resize() {
          throw Error(message)
        },
      },
      size,
    )
  for (const errno of ['EBADF', 'EIO', 'ENOTTY'])
    assert.equal(resize('ioctl(2) failed, ' + errno), false)
  assert.throws(() => resize('ioctl(2) failed, EINVAL'), /EINVAL/)
  assert.throws(() => resize('other failure, ENOTTY'), /other failure/)
})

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
