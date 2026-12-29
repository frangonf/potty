import React, { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  runGuestRecipe,
  type GuestRecipeResult,
  type WorkFile,
} from '@potty/session/guest'
import {
  digest,
  filterPasses,
  GUEST_BUILD,
  recipeArgv,
} from '../../../packages/protocol/src/files.ts'
import { verifyPatch } from '../../../packages/session/src/verify.ts'
import { inspectRepair, matchesReduction, type Repair } from './repair.ts'
import { Difference } from './difference.tsx'
import { download } from './download.ts'

type Target = 'original' | 'proposal' | 'reduced'
type Observation = GuestRecipeResult & {
  elapsed: number
  passed: boolean
  matches: boolean
  outputSha256: string
}
type Results = Partial<Record<Target, Observation>> & {
  proof?: Repair['evidence']
}
type Tone = 'plain' | 'warn' | 'ok'

function Contents({
  title,
  bytes,
  spaces,
}: {
  title: string
  bytes: Uint8Array
  spaces: boolean
}) {
  const text = new TextDecoder().decode(bytes).replaceAll('\n', '↵\n') || '∅'
  // All reviewed inputs are printable ASCII and LF. The return arrow can
  // never come from the file and makes a missing final LF visible.
  return (
    <div className="file">
      <div>
        <strong>{title}</strong>
        <small>{bytes.length} B</small>
      </div>
      <pre tabIndex={0}>{spaces ? text.replaceAll(' ', '·') : text}</pre>
    </div>
  )
}

function Digests({ review }: { review: Repair }) {
  const { base, reduced, evidence, proposal } = review
  const rows = [
    ['Guest image', GUEST_BUILD],
    ['Original bundle', base.id],
    ...base.manifest.map((file) => [file.path, file.sha256]),
    ['Recorded stdout', base.outputSha256],
    ['Patch', evidence.patchSha256],
    ['Proposed filter.sh', proposal.sha256],
    ['Candidate bundle', evidence.candidate],
    ['Claimed stdout', evidence.outputSha256],
    ['Reduced bundle', reduced.id],
    ...reduced.manifest
      .slice(1)
      .map((file) => ['Reduced ' + file.path, file.sha256]),
    ['Reduced stdout', reduced.outputSha256],
  ]
  return (
    <details>
      <summary>Bundle IDs and SHA-256 digests</summary>
      <dl>
        {rows.map(([key, value]) => (
          <div key={key}>
            <dt>{key}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </details>
  )
}

function Inputs({ review }: { review: Repair }) {
  const { base, script, evidence, reduced, starts } = review
  const [spaces, reveal] = useState(false)
  const file = (title: string, bytes: Uint8Array) => (
    <Contents title={title} bytes={bytes} spaces={spaces} />
  )
  return (
    <>
      <section>
        <div className="line">
          <h2>Review the change</h2>
          <label className="spaces">
            <input
              type="checkbox"
              checked={spaces}
              onChange={(event) => reveal(event.target.checked)}
            />{' '}
            Show spaces
          </label>
        </div>
        <p>
          CI reports a mismatch despite exit 0. It says the proposal{' '}
          {evidence.passed ? 'passed' : 'failed'} with exit {evidence.exitCode}.
          The check compares stdout byte for byte.
        </p>
        <div className="pair">
          {file('Original · filter.sh', base.files[0]!.bytes)}
          {file('Proposed · filter.sh', new TextEncoder().encode(script))}
          {file('Input · input.txt', base.files[1]!.bytes)}
          {file('Expected · expected.txt', base.files[2]!.bytes)}
        </div>
        <p className="legend">
          {spaces && '· marks each space. '}↵ marks each line feed. ∅ marks an
          empty file. Both scripts receive the same input. The original expected
          bytes stay outside the guests.
        </p>
      </section>
      <section>
        <h2>Smaller failing example</h2>
        <p>
          The reduced case keeps the original script and{' '}
          {starts.length === 1
            ? 'paired rows starting at line ' + starts[0]
            : 'a block of paired rows that occurs more than once'}
          . It can help explain the mismatch. Verification always uses the full
          case.
        </p>
        <div className="pair">
          {file('Reduced input', reduced.files[1]!.bytes)}
          {file('Reduced expectation', reduced.files[2]!.bytes)}
        </div>
        <Digests review={review} />
      </section>
    </>
  )
}

function Observations({
  review,
  results,
}: {
  review: Repair
  results: Results
}) {
  const { proof } = results
  if (!results.original) return null
  return (
    <section>
      <h2>Local results</h2>
      <div className="observations">
        {(['original', 'proposal', 'reduced'] as const).map((target) => {
          const observed = results[target]
          if (!observed) return null
          const files =
            target === 'reduced' ? review.reduced.files : review.base.files
          return (
            <article key={target}>
              <h3>
                {
                  {
                    original: 'Original',
                    proposal: 'Proposal',
                    reduced: 'Reduced case',
                  }[target]
                }
              </h3>
              <strong className={observed.passed ? 'ok' : 'warn'}>
                {observed.passed ? 'Passed' : 'Failed'} · Exit{' '}
                {observed.exitCode}
              </strong>
              <small>
                {observed.elapsed} ms ·{' '}
                {observed.matches ? 'Matches' : 'Differs from'} CI
              </small>
              <Difference expected={files[2]!.bytes} actual={observed.stdout} />
              <details>
                <summary>Output SHA-256</summary>
                <code>{observed.outputSha256}</code>
              </details>
            </article>
          )
        })}
      </div>
      {proof && (
        <>
          <p>
            This only checks the original input. A script that prints the
            expected answer could also pass.
          </p>
          <button
            onClick={() =>
              download(JSON.stringify(proof), 'potty-evidence.json')
            }
          >
            Download local evidence
          </button>
        </>
      )}
    </section>
  )
}

function unknownOutcome(error: unknown) {
  // The trusted worker maps these errors to fixed diagnostics. Other
  // exceptions could include private URLs, script contents or stack traces.
  const reason = error instanceof Error ? error.message : ''
  const safe =
    /^(?:Missing guest image|Guest image digest mismatch|Guest recipe (?:timed out|ended with signal \d+|output too large|lost connection|lost its exit status|could not start))$/
  return (
    'Outcome unknown. ' +
    (safe.test(reason)
      ? reason + '.'
      : 'Check the local build and browser support.')
  )
}

function App() {
  const [review, show] = useState<Repair>()
  const [results, display] = useState<Results>({})
  const [message, report] = useState<{ text: string; tone: Tone }>({
    text: '',
    tone: 'plain',
  })
  const [busy, working] = useState(false)
  const active = useRef<AbortController | null>(null)
  useEffect(() => {
    window.addEventListener('pagehide', clear)
    return () => {
      active.current?.abort()
      window.removeEventListener('pagehide', clear)
    }
  }, [])

  function cancel() {
    active.current?.abort()
    active.current = null
    working(false)
    display({})
    report({ text: 'Cancelled. Outcome unknown.', tone: 'warn' })
  }
  function clear() {
    cancel()
    show(undefined)
    report({ text: '', tone: 'plain' })
  }
  async function inspect(files: FileList) {
    clear()
    const control = new AbortController()
    active.current = control
    working(true)
    report({ text: 'Checking the four files…', tone: 'plain' })
    try {
      const next = await inspectRepair(files)
      if (control.signal.aborted) return
      show(next)
      report({ text: 'Ready for review. No script has run.', tone: 'plain' })
    } catch (error) {
      if (!control.signal.aborted) report({ text: error.message, tone: 'warn' })
    } finally {
      if (active.current === control) {
        active.current = null
        working(false)
      }
    }
  }

  async function run(mode: 'original' | 'verify' | 'reduced') {
    if (!review || active.current) return
    const before = results.original
    if (mode === 'reduced' && !before?.matches) return
    display(mode === 'reduced' ? { ...results, reduced: undefined } : {})
    const control = new AbortController()
    const { signal } = control
    active.current = control
    working(true)
    const { base, reduced, patch, evidence } = review
    let originalMismatch = false
    async function check(target: Target, files: WorkFile[]) {
      signal.throwIfAborted()
      report({
        text: 'Running the ' + target + ' in a fresh offline guest…',
        tone: 'plain',
      })
      const start = performance.now()
      const result = await runGuestRecipe('filter', files, { signal })
      const elapsed = Math.round(performance.now() - start)
      const outputSha256 = await digest(result.stdout)
      signal.throwIfAborted()
      const claim = { original: base, reduced, proposal: evidence }[target]
      const matches =
        claim.exitCode === result.exitCode &&
        claim.outputSha256 === outputSha256
      const passed = filterPasses(
        target === 'reduced' ? reduced.files : base.files,
        result,
      )
      const observed = { ...result, elapsed, outputSha256, matches, passed }
      if (target === 'original' && !matches) originalMismatch = true
      display((current) => ({ ...current, [target]: observed }))
      return observed
    }
    try {
      if (mode === 'verify') {
        // verifyPatch withholds the second run unless the complete original
        // failure reproduces. A prior single run never authorizes a proposal.
        let first = true
        const proof = await verifyPatch(base, patch, (files) => {
          const target = first ? 'original' : 'proposal'
          first = false
          return check(target, files)
        })
        signal.throwIfAborted()
        display((current) => ({ ...current, proof }))
        const agrees = JSON.stringify(proof) === JSON.stringify(evidence)
        report({
          text:
            (proof.passed ? 'Proposal passed. ' : 'Proposal failed. ') +
            (agrees
              ? 'CI evidence matches both runs.'
              : 'CI evidence differs from the local result.'),
          tone: agrees && proof.passed ? 'ok' : 'warn',
        })
      } else {
        const selected = mode === 'reduced' ? reduced : base
        const observed = await check(mode, structuredClone(selected.files))
        signal.throwIfAborted()
        if (!observed.matches)
          report({
            text: 'The local result differs from the recorded failure.',
            tone: 'warn',
          })
        else if (mode === 'original')
          report({
            text: 'Original failure reproduced. Compare the output below.',
            tone: 'plain',
          })
        else if (matchesReduction(review, before!.stdout, observed.stdout))
          report({
            text: 'Reduced case reproduced the same mismatch.',
            tone: 'plain',
          })
        else
          report({
            text: 'The reduced result matches its recording but differs from the original mismatch.',
            tone: 'warn',
          })
      }
    } catch (error) {
      if (!signal.aborted)
        report({
          text: originalMismatch
            ? 'Original result differs from CI. Proposal skipped.'
            : unknownOutcome(error),
          tone: 'warn',
        })
    } finally {
      if (active.current === control) {
        active.current = null
        working(false)
      }
    }
  }

  return (
    <>
      <header>
        <span className="mark">&gt;_</span>Potty <span> / </span> CI review{' '}
        <small>Offline Linux</small>
      </header>
      <main>
        <div className="line">
          <h1>Review a CI repair</h1>
          {review && <button onClick={clear}>Clear review</button>}
        </div>
        {!review && (
          <section className="intro">
            <h2>Open the four files together</h2>
            <p>
              Extract <code>potty-repair-demo</code> from a Headless acceptance
              run. Choose only the four JSON files. They stay in this tab.
              Opening them starts no shell.
            </p>
            <dl>
              <div>
                <dt>failure.json</dt>
                <dd>Original script, input and expected output</dd>
              </div>
              <div>
                <dt>reduced.json</dt>
                <dd>Smaller example of the mismatch</dd>
              </div>
              <div>
                <dt>patch.json</dt>
                <dd>Replacement for filter.sh</dd>
              </div>
              <div>
                <dt>evidence.json</dt>
                <dd>Claimed result to verify independently</dd>
              </div>
            </dl>
          </section>
        )}
        <div className="line">
          <label className="picker">
            <input
              disabled={busy}
              type="file"
              accept=".json,application/json"
              multiple
              aria-label="Select four JSON files"
              onChange={(event) => {
                const files = event.currentTarget.files
                if (files?.length) void inspect(files)
                event.currentTarget.value = ''
              }}
            />
            {review ? 'Replace files' : 'Select four JSON files'}
          </label>
          <small>
            Use trusted, non-sensitive fixtures. Hashes cannot establish
            authorship.
          </small>
        </div>
        {review && (
          <>
            <Inputs key={review.evidence.patchSha256} review={review} />
            <section>
              <h2>Run reviewed scripts</h2>
              <code className="command">{recipeArgv('filter').join(' ')}</code>
              <p>
                Each run uses a fresh offline Linux guest in /work with LC_ALL=C
                and read-only files. No host files, credentials or network. Run
                only code you trust.
              </p>
              <p>
                Verification runs the full original again, then the proposal in
                another guest if the failure matches. Run the reduced case
                separately after reproducing the original.
              </p>
              <div className="line">
                {busy ? (
                  <button onClick={cancel}>Cancel run</button>
                ) : (
                  <>
                    <button onClick={() => run('original')}>
                      Run original
                    </button>
                    <button className="primary" onClick={() => run('verify')}>
                      Verify both scripts
                    </button>
                    <button
                      disabled={!results.original?.matches}
                      onClick={() => run('reduced')}
                    >
                      Run reduced case
                    </button>
                  </>
                )}
              </div>
            </section>
          </>
        )}
        <div role="status" className={message.tone}>
          {message.text}
        </div>
        {review && <Observations review={review} results={results} />}
      </main>
    </>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
