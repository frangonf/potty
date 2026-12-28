import wire from '../../protocol/src/wire.ts'
import type { Action, Attachment, Event, Snapshot } from './index.ts'

type Input = Extract<Action, { type: 'key' | 'resize' | 'mouse' }>
export type Scenario = {
  ready: string
  steps: readonly { action: Input; marker: string }[]
}

function marker(value: unknown) {
  return (
    typeof value === 'string' &&
    value.length <= 240 &&
    value.trim() !== '' &&
    !/[\p{Cc}\p{Cs}]/u.test(value)
  )
}

export function validateScenario(value: unknown): asserts value is Scenario {
  if (
    !wire.isRecord(value) ||
    Object.keys(value).length !== 2 ||
    !marker(value.ready) ||
    !Array.isArray(value.steps) ||
    value.steps.length > 64
  )
    throw Error('Expected a readiness marker and up to 64 steps')
  for (const step of value.steps) {
    if (
      !wire.isRecord(step) ||
      Object.keys(step).length !== 2 ||
      !marker(step.marker)
    )
      throw Error('Invalid scenario checkpoint')
    wire.validateRequest(step.action)
    if (!['key', 'resize', 'mouse'].includes(step.action.type))
      throw Error('Unsupported scenario action')
  }
}

// Use a separate listener per controllable test PTY. Observe from open, since
// the first snapshot can arrive before the attachment becomes available.
export function scenarioRunner() {
  let latest: Extract<Event, { type: 'snapshot' }> | undefined
  let session: string | undefined
  let ended = false
  let running = false
  let check: (() => void) | undefined

  function receive(event: Event) {
    if (event.type === 'ready' || event.type === 'snapshot') {
      session ??= event.sessionId
      if (event.sessionId !== session) return
      if (event.type === 'snapshot' && event.sequence > (latest?.sequence ?? 0))
        latest = event
    }
    if (event.type === 'exit' || event.type === 'error') ended = true
    check?.()
  }

  async function run(
    attachment: Pick<Attachment, 'sessionId' | 'send' | 'readOnly'>,
    scenario: Scenario,
    {
      signal,
      timeoutMs = 10000,
    }: { signal?: AbortSignal; timeoutMs?: number } = {},
  ): Promise<Snapshot> {
    if (running) throw Error('Scenario already running')
    if (attachment.readOnly || (session && session !== attachment.sessionId))
      throw Error('Expected control of the same session')
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000)
      throw Error('Invalid scenario timeout')
    const plan = structuredClone(scenario)
    validateScenario(plan)
    session = attachment.sessionId
    running = true
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      check?.()
    }, timeoutMs)
    function ensureLive() {
      if (timedOut) throw Error('Scenario timed out')
      signal?.throwIfAborted()
      if (ended) throw Error('Scenario session ended')
    }
    async function wait(marker: string, after = 0, action?: Input) {
      const result = new Promise<Snapshot>((resolve, reject) => {
        check = () => {
          try {
            ensureLive()
          } catch (e) {
            reject(e)
            return
          }
          if (!latest || latest.sequence <= after) return
          const frame = latest.snapshot
          if (
            action?.type === 'resize' &&
            (frame.rows !== action.rows || frame.cols !== action.cols)
          )
            return
          // The raw line text still includes concealed cells.
          if (
            frame.visibleLines.some(
              (line) =>
                line.text.includes(marker) &&
                !frame.cells.some(
                  (cell) => cell.row === line.row && cell.invisible,
                ),
            )
          )
            resolve(frame)
        }
        signal?.addEventListener('abort', check)
        check()
      })
      try {
        return await result
      } finally {
        if (check) signal?.removeEventListener('abort', check)
        check = undefined
      }
    }
    try {
      let screen = await wait(plan.ready)
      for (const { action, marker } of plan.steps) {
        ensureLive()
        const after = latest!.sequence
        if (!attachment.send(action)) throw Error('Scenario input refused')
        screen = await wait(marker, after, action)
      }
      signal?.throwIfAborted()
      return screen
    } finally {
      clearTimeout(timer)
      running = false
    }
  }
  return { receive, run }
}
