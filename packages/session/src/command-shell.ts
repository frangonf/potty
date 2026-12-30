import type { Submission } from './command-pty.ts'
import type { ShellReport } from './command-stream.ts'
import type {
  CommandEvent,
  CommandOutput,
  CommandResult,
  CommandShell,
} from './guest.ts'
import {
  openTerminal,
  type Workspace,
  type Action,
  type TerminalView,
} from './index.ts'

type Pending = {
  ordinal: number
  id: string
  submitted: number
  started?: number
  interrupted: boolean
}

function output(report: ShellReport, capture: boolean): CommandOutput {
  if (!capture) return { kind: 'unavailable', reason: 'disabled' }
  if (report.ambiguous) return { kind: 'unavailable', reason: 'ambiguous' }
  if (!report.transcript) return { kind: 'unavailable', reason: 'nonlinear' }
  return { kind: 'text', scope: 'pty', ...report.transcript }
}

// Independent of the latest screen. The Worker can coalesce hundreds of
// snapshots while a single start and completion are in flight.
export class CommandController {
  #pending?: Pending
  #listeners = new Set<(event: CommandEvent) => void>()

  get active() {
    return this.#pending?.started !== undefined
      ? this.#pending.ordinal
      : undefined
  }

  #emit(event: CommandEvent) {
    for (const listener of [...this.#listeners]) {
      if (!this.#listeners.has(listener)) continue
      try {
        listener({ ...event })
      } catch {
        this.#listeners.delete(listener)
      }
    }
  }

  started(value: unknown) {
    const p = this.#pending
    if (!p || p.ordinal !== value || p.started !== undefined) return false
    p.started = performance.now()
    this.#emit({ type: 'started', id: p.id, source: 'shell' })
    return true
  }

  accepted(ordinal: number, event: Action) {
    const pending = this.#pending
    if (
      pending &&
      pending.ordinal === ordinal &&
      ((event.type === 'input' && event.text === '\x03') ||
        (event.type === 'key' &&
          event.action !== 'release' &&
          event.code === 'KeyC' &&
          event.mods === 2))
    )
      pending.interrupted = true
  }

  async connect(
    workspace: Workspace,
    submit: (request: Submission) => Promise<ShellReport>,
    stop: (error: Error) => void,
    signal?: AbortSignal,
  ): Promise<CommandShell> {
    const abort = () => stop(Error('Command shell startup cancelled'))
    signal?.addEventListener('abort', abort, { once: true })
    const timer = setTimeout(
      () => stop(Error('Command shell open timed out')),
      60000,
    )
    let handle
    let ended = false
    try {
      signal?.throwIfAborted()
      handle = await openTerminal(workspace)
      handle.subscribe((event) => {
        if (event.type !== 'error' && event.type !== 'exit') return
        ended = true
        stop(Error('Command shell ended'))
        if (!this.#pending) this.#listeners.clear()
      })
      signal?.throwIfAborted()
      if (ended || handle.readOnly) throw Error('Command shell unavailable')
    } catch (error) {
      stop(error)
      throw error
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
    }
    const { sessionId, readOnly, subscribe } = handle
    const current = () => (ended ? undefined : this.#pending)
    const terminal: TerminalView = Object.freeze({
      sessionId,
      readOnly,
      subscribe,
      get commandId() {
        const pending = current()
        return pending?.started === undefined ? undefined : pending.id
      },
      send: handle.send,
    })
    let ordinal = 0
    let closing: Promise<void> | undefined
    return {
      terminal,
      onCommand: (listener) => {
        if (ended || typeof listener !== 'function')
          throw Error('Command subscription unavailable')
        if (this.#listeners.size >= 8) throw Error('Too many command listeners')
        const view = (event: CommandEvent) => listener(event)
        this.#listeners.add(view)
        return () => {
          this.#listeners.delete(view)
        }
      },
      run: async (script, options = {}) => {
        const { capture, timeoutMs = 300000 } = options
        if (ended) throw Error('Command shell closed')
        if (this.#pending) throw Error('Command shell busy')
        if (
          typeof script !== 'string' ||
          script.length > 65536 ||
          !script.trim() ||
          script.includes('\0') ||
          !script.isWellFormed() ||
          new TextEncoder().encode(script).length > 65536
        )
          throw Error('Expected 1 to 65536 UTF-8 bytes of shell source')
        if (
          capture !== undefined &&
          (capture !== true || !Object.hasOwn(options, 'capture'))
        )
          throw Error('Invalid capture option')
        if (
          !Number.isInteger(timeoutMs) ||
          timeoutMs < 1 ||
          timeoutMs > 2147483647
        )
          throw Error('Invalid command timeout')
        const id = sessionId + ':' + ++ordinal
        const pending: Pending = {
          id,
          ordinal,
          submitted: performance.now(),
          interrupted: false,
        }
        this.#pending = pending
        const timeout = setTimeout(
          () => stop(Error('Command timed out')),
          timeoutMs,
        )
        const elapsed = () =>
          Math.max(
            0,
            performance.now() - (pending.started ?? pending.submitted),
          )
        let result: CommandResult
        try {
          const report = await submit({ ordinal, script, capture: !!capture })
          if (
            ended ||
            report.ordinal !== this.active ||
            (!capture && report.transcript)
          )
            throw Error('Unexpected command report')
          const { exitCode, cwd } = report
          result = {
            id,
            source: 'shell',
            exitCode,
            cwd,
            durationMs: elapsed(),
            output: output(report, !!capture),
            outcome:
              exitCode === 0
                ? 'succeeded'
                : exitCode === 130 && pending.interrupted
                  ? 'interrupted'
                  : 'failed',
          }
        } catch {
          stop(Error('Command outcome unknown'))
          result = {
            id,
            source: 'unknown',
            outcome: 'unknown',
            exitCode: null,
            cwd: null,
            durationMs: elapsed(),
            output: { kind: 'unavailable', reason: 'unknown' },
          }
        } finally {
          clearTimeout(timeout)
          this.#pending = undefined
        }
        const { output: _private, ...metadata } = result
        this.#emit({ type: 'completed', ...metadata })
        if (ended) this.#listeners.clear()
        return result
      },
      interrupt: () =>
        terminal.commandId !== undefined &&
        terminal.send({ type: 'input', text: '\x03' }),
      dispose: () => {
        if (!closing) {
          ended = true
          if (!this.#pending) this.#listeners.clear()
          void handle.detach().catch(() => {})
          // No handoff follows disposal of this private guest. Revoke the
          // worker synchronously instead of draining unacknowledged input.
          stop(Error('Command shell closed'))
          closing = workspace.dispose()
        }
        return closing
      },
    }
  }
}
