import { createGuest } from '@potty/session/guest'
import type { Attachment, Snapshot } from '@potty/session'
import { mountTerminal } from '../../../packages/client-core/src/index.ts'
import { scenarioRunner } from '../../../packages/session/src/scenario.ts'
import { describe, replayPair, review, saveReview } from './dispatch-review.ts'
import { diffScreens } from '../../../packages/protocol/src/screen-diff.ts'

type Build = { name: string; url: string; sha256: string }
declare const PREVIEW_BUILDS: [Build, Build]
const report = document.querySelector<HTMLElement>('#review')!
const timeline = document.querySelector<HTMLElement>('#timeline')!
const save = document.querySelector<HTMLButtonElement>('#save')!
const start = document.querySelector<HTMLButtonElement>('#start')!
const stop = document.querySelector<HTMLButtonElement>('#stop')!
const replay = document.querySelector<HTMLButtonElement>('#replay')!
const linked = document.querySelector<HTMLInputElement>('#linked')!
const status = document.querySelector<HTMLOutputElement>('#status')!
const panes = Array.from(document.querySelectorAll<HTMLElement>('.view'))
document.querySelectorAll('code').forEach((el, i) => {
  const hash = PREVIEW_BUILDS[i]!.sha256
  el.textContent = hash.slice(0, 12)
  el.title = hash
})

function compare(before: Snapshot, after: Snapshot) {
  const diff = diffScreens(before, after)
  status.toggleAttribute('data-changed', !diff.equal)
  status.textContent = describe(diff)
}

let current: AbortController | undefined
function finish(message: string) {
  const last = current
  current = undefined
  last?.abort()
  report.hidden = true
  save.onclick = null
  timeline.replaceChildren()
  start.disabled = false
  replay.disabled = false
  stop.disabled = true
  for (const pane of panes) pane.textContent = 'Guest stopped'
  status.removeAttribute('data-changed')
  status.textContent = message
}

async function launch(automated: boolean) {
  finish(automated ? 'Replaying…' : 'Loading guests…')
  current = new AbortController()
  const { signal } = current
  start.disabled = replay.disabled = true
  stop.disabled = false
  const screens: Snapshot[] = []
  const attachments: Attachment[] = []
  let interactive = false
  function update() {
    if (interactive && screens[0] && screens[1]) compare(screens[0], screens[1])
  }
  async function open(build: Build, i: number) {
    let initialSize: { cols: number; rows: number } | undefined
    const runner = scenarioRunner()
    const view = mountTerminal(
      panes[i]!,
      (event) => {
        if (event.type === 'resize')
          initialSize = { cols: event.cols, rows: event.rows }
        if (!interactive && (automated || event.type !== 'resize')) return false
        if (!attachments[i]?.send(event)) return false
        if (
          linked.checked &&
          (event.type === 'key' || event.type === 'mouse')
        ) {
          if (!attachments[1 - i]?.send(event)) finish('Linked input refused')
        }
        return true
      },
      { fontSize: 14 },
    )
    signal.addEventListener('abort', () => view.dispose(), { once: true })
    // Use one known grid across replay hosts. Keep viewport changes out of the
    // scenario until the last paired checkpoint, then return to the live layout.
    view.resize()
    const guest = await createGuest({
      tools: [build],
      initialSize: automated ? { cols: 56, rows: 14 } : initialSize,
      memoryMiB: 256,
      signal,
    })
    if (signal.aborted) {
      await guest.dispose()
      throw signal.reason
    }
    signal.addEventListener(
      'abort',
      () => {
        void guest.dispose()
      },
      { once: true },
    )
    const attachment = await guest.create(
      (event) => {
        if (signal.aborted) return
        runner.receive(event)
        if (event.type === 'snapshot') {
          screens[i] = event.snapshot
          view.render(event.snapshot)
          update()
        }
        if (event.type === 'error') finish(event.message)
        if (event.type === 'exit') finish('Exited with code ' + event.exitCode)
      },
      { name: build.name, argv: ['/tmp/potty-bin/' + build.name] },
    )
    signal.throwIfAborted()
    attachments[i] = attachment
    view.resize()
    view.status('Browser Linux')
    return { view, runner, attachment }
  }
  try {
    const views = await Promise.all(PREVIEW_BUILDS.map(open))
    signal.throwIfAborted()
    if (automated) {
      const history = await replayPair(views, signal)
      signal.throwIfAborted()
      timeline.replaceChildren(review(history))
      save.onclick = () =>
        saveReview(
          history,
          PREVIEW_BUILDS.map((build) => build.sha256),
        )
      report.hidden = false
    }
    interactive = true
    if (automated) for (const { view } of views) view.resize()
    replay.disabled = false
    update()
    views[0]?.view.focus()
  } catch (e) {
    if (!signal.aborted) finish(e.message)
  }
}
start.onclick = () => launch(false)
replay.onclick = () => launch(true)
stop.onclick = () => finish('Stopped')
window.addEventListener('pagehide', () => finish('Stopped'))
