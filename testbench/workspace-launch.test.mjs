import { test } from 'node:test'
import assert from 'node:assert/strict'
import { panelWorkspace } from '../dist/runtime/apps/workspace/launch.mjs'

test('a task that exits before mount hands its last screen and exit to exactly one panel', async () => {
  const channel = { sessionId: 'task' }
  const panels = panelWorkspace({
    async create(receive) {
      receive({ type: 'ready' })
      receive({ type: 'snapshot', sequence: 1 })
      receive({ type: 'snapshot', sequence: 2 })
      receive({ type: 'exit', exitCode: 0 })
      return channel
    },
    async open() {
      throw Error('Unknown session')
    },
  })
  const sessionId = await panels.start({ argv: ['/bin/true'] })
  const seen = []
  assert.equal(
    await panels.open({ sessionId }, (event) => seen.push(event)),
    channel,
  )
  assert.deepEqual(seen, [
    { type: 'ready' },
    { type: 'snapshot', sequence: 2 },
    { type: 'exit', exitCode: 0 },
  ])
  await assert.rejects(
    panels.open({ sessionId }, () => {}),
    /Unknown session/,
  )
})

test('an observer never inherits an unclaimed controller and cleanup releases it only once', async () => {
  let detached = 0
  const panels = panelWorkspace({
    async create() {
      return {
        sessionId: 'task',
        async detach() {
          detached++
        },
      }
    },
    async open({ observe }) {
      assert.equal(detached, 1)
      return { readOnly: observe }
    },
  })
  const sessionId = await panels.start()
  const observer = await panels.open({ sessionId, observe: true }, () => {})
  assert.equal(observer.readOnly, true)
  await panels.discard()
  assert.equal(detached, 1)
  await panels.start()
  await panels.discard()
  assert.equal(detached, 2)
})
