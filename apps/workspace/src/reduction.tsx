import React, { useEffect, useRef, useState } from 'react'
import { runGuestRecipe, type WorkFile } from '@potty/session/guest'
import { createBundle } from '../../../packages/protocol/src/bundle.ts'
import { reduceFilter } from '../../../packages/session/src/reduce.ts'
import { download } from './download.ts'

export function Reduction({
  files,
  stdout,
  assets,
}: {
  files: WorkFile[]
  stdout: Uint8Array
  assets?: string
}) {
  const active = useRef<AbortController | null>(null)
  const [message, report] = useState('')
  const [reduced, setReduced] = useState<string>()
  useEffect(() => () => active.current?.abort(), [])
  async function start() {
    const controller = new AbortController()
    const signal = controller.signal
    active.current = controller
    setReduced(undefined)
    let runs = 0
    try {
      const result = await reduceFilter(files, stdout, (selection) => {
        signal.throwIfAborted()
        report('Running check ' + ++runs + ' of up to 10…')
        return runGuestRecipe('filter', selection, { assets, signal })
      })
      signal.throwIfAborted()
      if (!result) return report('No smaller repeatable case found.')
      const text = await createBundle('filter', result.files, result.result)
      signal.throwIfAborted()
      setReduced(text)
      report(
        'Input reduced from ' +
          files[1]!.bytes.length +
          ' to ' +
          result.files[1]!.bytes.length +
          ' bytes · ' +
          result.runs +
          ' runs',
      )
    } catch (e) {
      if (!signal.aborted) report(e.message)
    } finally {
      if (active.current === controller) active.current = null
    }
  }
  return (
    <details>
      <summary>Reduce failure</summary>
      <p>
        Run the same script up to 10 times offline with fewer paired input and
        expected lines. Requires 2–256 lines, one output per input. The original
        check stays unchanged.
      </p>
      {active.current ? (
        <button
          onClick={() => {
            active.current?.abort()
            active.current = null
            report('Reduction cancelled.')
          }}
        >
          Stop reduction
        </button>
      ) : (
        <button onClick={start}>Run reduction</button>
      )}
      <p aria-live="polite">{message}</p>
      {reduced && (
        <button onClick={() => download(reduced, 'potty-reduced.json')}>
          Download reduced case
        </button>
      )}
    </details>
  )
}
