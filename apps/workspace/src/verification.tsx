import React, { useEffect, useRef, useState } from 'react'
import { runGuestRecipe } from '@potty/session/guest'
import { verifyPatch } from '../../../packages/session/src/verify.ts'
import { download } from './download.ts'

export function Verification({
  base,
  patch,
  assets,
}: {
  base: Parameters<typeof verifyPatch>[0]
  patch: string
  assets?: string
}) {
  const active = useRef<AbortController | null>(null)
  const [message, report] = useState('')
  const [proof, setProof] = useState<Awaited<ReturnType<typeof verifyPatch>>>()
  useEffect(() => () => active.current?.abort(), [])
  async function verify() {
    const controller = new AbortController()
    active.current = controller
    setProof(undefined)
    report('Reproducing the baseline…')
    let first = true
    try {
      const result = await verifyPatch(base, patch, (files) => {
        controller.signal.throwIfAborted()
        if (!first) report('Checking the proposed fix…')
        first = false
        return runGuestRecipe('filter', files, {
          assets,
          signal: controller.signal,
        })
      })
      if (!controller.signal.aborted) {
        setProof(result)
        report(result.passed ? 'Verified fix' : 'Candidate failed')
      }
    } catch (e) {
      if (!controller.signal.aborted) report(e.message)
    } finally {
      if (active.current === controller) active.current = null
    }
  }
  return (
    <>
      <p>
        Run the original and proposed scripts in separate offline guests. Only
        run code you trust.
      </p>
      {active.current ? (
        <button
          onClick={() => {
            active.current?.abort()
            active.current = null
            report('Verification cancelled.')
          }}
        >
          Cancel verification
        </button>
      ) : (
        <button className="primary" onClick={verify}>
          Verify both scripts
        </button>
      )}
      <strong aria-live="polite">{message}</strong>
      {proof && (
        <div>
          Baseline reproduced · Candidate exit {proof.exitCode}
          <p>These results cover only the reviewed input.</p>
          <code>Output SHA-256 {proof.outputSha256}</code>
          <button
            onClick={() =>
              download(JSON.stringify(proof), 'potty-evidence.json')
            }
          >
            Download evidence
          </button>
        </div>
      )}
    </>
  )
}
