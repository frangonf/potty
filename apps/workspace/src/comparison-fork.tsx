import React, { useEffect, useRef, useState } from 'react'
import { agentSession, type AgentSession } from '@potty/session'
import {
  createGuest,
  runGuestRecipe,
  type GuestWorkspace,
  type WorkFile,
} from '@potty/session/guest'
import { validateRecipe } from '../../../packages/protocol/src/files.ts'
import type { parseBundle } from '../../../packages/protocol/src/bundle.ts'
import { download } from './download.ts'

// Only the built-in failed example offers this exercise. No bundle text
// becomes shell input. The scripted agent receives just the revocable handle.
const fix = 'echo expected > actual.txt && echo "Edit complete"'
const fake = 'echo PASSED'
const display = (file: WorkFile) => new TextDecoder().decode(file.bytes)

type Editor = { guest: GuestWorkspace; session: AgentSession }
type Approval = { line: string; answer: (allow: boolean) => void }

export function ComparisonFork({
  base,
  assets,
  discard,
}: {
  base: Awaited<ReturnType<typeof parseBundle>>
  assets?: string
  discard(): void
}) {
  const original = base.files.find((f) => f.path === 'actual.txt')!
  const expected = base.files.find((f) => f.path === 'expected.txt')!
  const [editor, setEditor] = useState<Editor>()
  const [pending, ask] = useState<Approval>()
  const [lines, show] = useState<string[]>([])
  const [message, report] = useState('Starting a separate editing guest…')
  const [review, setReview] = useState<WorkFile>()
  const [verified, pass] = useState(false)
  const [busy, working] = useState(false)
  const checking = useRef(false)
  const lifetime = useRef<AbortController | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    lifetime.current = controller
    const { signal } = controller
    let guest: GuestWorkspace | undefined
    let session: AgentSession | undefined
    async function start() {
      guest = await createGuest({ assets, workFiles: [original], signal })
      if (signal.aborted) return guest.dispose()
      const sessionId = await guest.start()
      signal.throwIfAborted()
      session = await agentSession(guest, {
        sessionId,
        receive(event) {
          if (signal.aborted) return
          if (event.type === 'snapshot')
            show(
              event.snapshot.visibleLines
                .map((line) => line.text.trimEnd())
                .filter(Boolean)
                .slice(-4),
            )
          if (event.type === 'error' || event.type === 'exit') {
            setEditor(undefined)
            report('Editing session ended.')
          }
        },
        approve(request, revoked) {
          if (
            request.type !== 'command' ||
            ![fix, fake].includes(request.text)
          ) {
            report('Blocked. The agent cannot edit expected.txt.')
            return false
          }
          return new Promise<boolean>((resolve) => {
            const answer = (allow: boolean) => {
              ask(undefined)
              if (!allow && !revoked.aborted)
                report('Proposal denied. You have control.')
              resolve(allow)
            }
            revoked.addEventListener('abort', () => answer(false), {
              once: true,
            })
            ask({ line: request.text, answer })
          })
        },
      })
      if (signal.aborted) return session.takeOver()
      setEditor({ guest, session })
      report('You have control.')
    }
    start().catch((error) => {
      if (!signal.aborted) report(error.message)
      void guest?.dispose()
    })
    return () => {
      controller.abort()
      session?.takeOver()
      void guest?.dispose()
    }
  }, [assets, original])

  async function propose(line: string) {
    if (!editor || checking.current || editor.session.control !== 'human')
      return
    const signal = lifetime.current!.signal
    if (signal.aborted) return
    setReview(undefined)
    pass(false)
    report('')
    const handle = editor.session.grant()
    try {
      if ((await handle.command(line)) && !signal.aborted)
        report('Command sent. Wait for output before review.')
    } catch (error) {
      if (!signal.aborted) report(error.message)
    } finally {
      editor.session.takeOver()
    }
  }

  async function check(action: 'read' | 'verify') {
    if (!editor || checking.current || editor.session.control !== 'human')
      return
    const signal = lifetime.current!.signal
    if (signal.aborted) return
    checking.current = true
    working(true)
    pass(false)
    try {
      if (action === 'read') {
        setReview(undefined)
        report('Reading actual.txt…')
        const [file] = await editor.guest.readWorkFiles!(['actual.txt'])
        if (signal.aborted) return
        validateRecipe('cmp', [expected, file!])
        setReview(file)
        report('Review the exact bytes before verifying.')
        return
      }
      if (!review) return
      report('Running cmp in a fresh guest…')
      const result = await runGuestRecipe('cmp', [expected, review], {
        assets,
        signal,
      })
      if (signal.aborted) return
      pass(result.exitCode === 0)
      report(
        result.exitCode === 0
          ? 'Verified fix · Exit 0'
          : 'Still failing · Exit ' + result.exitCode,
      )
    } catch (error) {
      if (!signal.aborted) report(error.message)
    } finally {
      checking.current = false
      if (!signal.aborted) working(false)
    }
  }
  return (
    <section className="case-fork">
      <strong>Scripted repair · Baseline exit 1</strong>
      <p>
        Only actual.txt goes to the editing guest. Each proposal needs approval.
        Taking over cancels pending input and leaves the guest running.
      </p>
      {editor && (
        <>
          <div className="case-details">
            <b>Editing guest</b>
            {lines.map((text, i) => (
              <code key={i}>{text}</code>
            ))}
          </div>
          {pending ? (
            <>
              <p>Proposed command followed by Enter</p>
              <div className="case-details">
                <code>{pending.line}</code>
              </div>
              <div className="actions">
                <button onClick={() => pending.answer(true)}>
                  Approve command
                </button>
                <button onClick={() => pending.answer(false)}>Deny</button>
                <button
                  onClick={() => {
                    editor.session.takeOver()
                    report('You have control. Proposal cancelled.')
                  }}
                >
                  Take over
                </button>
              </div>
            </>
          ) : (
            <fieldset disabled={busy}>
              <div className="actions">
                <button onClick={() => propose(fix)}>Propose fix</button>
                <button onClick={() => propose(fake)}>
                  Print false success
                </button>
                <button onClick={() => propose('echo actual > expected.txt')}>
                  Try changing expectation
                </button>
              </div>
              <button onClick={() => check('read')}>
                {review ? 'Refresh actual.txt' : 'Review actual.txt'}
              </button>
              {review && (
                <>
                  <div className="case-details">
                    Original actual.txt
                    <code>{JSON.stringify(display(original))}</code>
                    Proposed actual.txt
                    <code>{JSON.stringify(display(review))}</code>
                  </div>
                  <button onClick={() => check('verify')}>
                    Approve and verify
                  </button>
                  {verified && (
                    <button
                      onClick={() =>
                        download(
                          JSON.stringify({
                            base: base.id,
                            path: review.path,
                            replacement: display(review),
                            recipe: 'cmp',
                            exitCode: 0,
                          }),
                          'verified-change.json',
                        )
                      }
                    >
                      Download verified change
                    </button>
                  )}
                </>
              )}
            </fieldset>
          )}
        </>
      )}
      <p role="status">{message}</p>
      <button onClick={discard}>Stop editing guest</button>
    </section>
  )
}
