import { download } from './download.ts'
import React, { useEffect, useRef, useState } from 'react'
import { runGuestRecipe, type WorkFile } from '@potty/session/guest'
import {
  createBundle,
  MAX_BUNDLE_BYTES,
  parseBundle,
} from '../../../packages/protocol/src/bundle.ts'
import {
  GUEST_BUILD,
  fileManifest,
  recipePaths,
  filterPasses,
  recipeArgv,
  validateRecipe,
  type Recipe,
} from '../../../packages/protocol/src/files.ts'
import { firstMismatch } from '../../../packages/protocol/src/comparison.ts'
import type { GuestRecipeResult } from '@potty/session/guest'
import { Reduction } from './reduction.tsx'
import { ComparisonFork } from './comparison-fork.tsx'
import { CaseFork } from './case-fork.tsx'
import type { AnyWorkspace } from './types.ts'

type Preview = {
  files: WorkFile[]
  digests: string[]
  sample?: boolean
  saved?: Awaited<ReturnType<typeof parseBundle>>
  text?: string
}

function example(recipe: Recipe) {
  const values =
    recipe === 'cmp'
      ? ['expected\n', 'actual\n']
      : recipe === 'filter'
        ? [
            'cut -d " " -f2 "$1"\n',
            '200 ok\n500  retry\n201 created\n',
            'ok\nretry\ncreated\n',
          ]
        : ['pear\napple\nplum\n']
  return recipePaths(recipe).map((path, i) => ({
    path,
    bytes: new TextEncoder().encode(values[i]),
  }))
}

function literal(row: string | null) {
  if (row === null) return 'End of file'
  return JSON.stringify(row).replace(
    /[\x7f-\xff]/g,
    (c) => '\\x' + c.charCodeAt(0).toString(16),
  )
}

function Difference({
  expected,
  actual,
}: {
  expected: Uint8Array
  actual: Uint8Array
}) {
  const diff = firstMismatch(expected, actual)
  if (!diff) return <p>Standard output matches exactly.</p>
  return (
    <div className="difference">
      <strong>First difference · line {diff.line}</strong>
      Expected<code>{literal(diff.expected)}</code>
      Actual<code>{literal(diff.actual)}</code>
    </div>
  )
}

export function Bundles({
  workspace,
  assets,
}: {
  workspace: AnyWorkspace
  assets?: string
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const pending = useRef<AbortController | null>(null)
  const [recipe, choose] = useState<Recipe>('cmp')
  const [preview, show] = useState<Preview>()
  const [observed, display] = useState<GuestRecipeResult & { id: string }>()
  const [message, report] = useState('')
  const [forking, fork] = useState(false)
  const [busy, working] = useState(false)
  const paths = recipePaths(recipe)
  useEffect(() => () => pending.current?.abort(), [])
  function reset() {
    pending.current?.abort()
    pending.current = null
    if (picker.current) picker.current.value = ''
    working(false)
    fork(false)
    show(undefined)
    display(undefined)
    report('')
  }

  async function review(source: 'example' | 'project' | File) {
    reset()
    const control = new AbortController()
    pending.current = control
    working(true)
    try {
      let next: Omit<Preview, 'digests'>
      if (typeof source === 'string') {
        const files =
          source === 'example'
            ? example(recipe)
            : await workspace.readWorkFiles!(paths)
        validateRecipe(recipe, files)
        next = { files, sample: source === 'example' }
      } else {
        if (source.size > MAX_BUNDLE_BYTES)
          throw Error('Bundle exceeds 128 KiB.')
        const text = new TextDecoder('utf-8', {
          fatal: true,
          ignoreBOM: true,
        }).decode(await source.arrayBuffer())
        const saved = await parseBundle(text)
        next = { files: saved.files, saved, text }
      }
      const manifest = await fileManifest(next.files)
      if (control.signal.aborted) return
      if (next.saved) choose(next.saved.recipe)
      show({ ...next, digests: manifest.map((file) => file.sha256) })
      report('Ready for review · No command has run')
    } catch (e) {
      if (!control.signal.aborted) report(e.message)
    } finally {
      if (!control.signal.aborted) working(false)
    }
  }

  async function run() {
    if (!preview || busy) return
    const control = new AbortController()
    pending.current = control
    working(true)
    display(undefined)
    report('Running in a fresh offline guest…')
    try {
      const result = await runGuestRecipe(recipe, preview.files, {
        assets,
        signal: control.signal,
      })
      const text = await createBundle(recipe, preview.files, result)
      const actual = await parseBundle(text)
      if (control.signal.aborted) return
      const match = preview.saved
        ? (actual.id === preview.saved.id ? 'Matched' : 'Different result') +
          ' · '
        : ''
      display({ ...result, id: actual.id })
      report(
        match +
          (recipe === 'filter'
            ? filterPasses(preview.files, result)
              ? 'Check passed · '
              : 'Check failed · '
            : '') +
          'Exit ' +
          result.exitCode +
          (recipe === 'sort' ? ' · Output SHA-256 ' + actual.outputSha256 : ''),
      )
      if (!preview.saved) show({ ...preview, text, saved: actual })
    } catch (e) {
      if (!control.signal.aborted) report(e.message)
    } finally {
      if (!control.signal.aborted) working(false)
    }
  }

  return (
    <>
      <button
        className="bundle-open"
        onClick={() => dialog.current?.showModal()}
      >
        Bundles…
      </button>
      <dialog
        aria-label="Execution bundles"
        className="bundle"
        ref={dialog}
        onClose={reset}
      >
        {forking && preview?.saved ? (
          recipe === 'cmp' ? (
            <ComparisonFork
              base={preview.saved}
              assets={assets}
              discard={() => fork(false)}
            />
          ) : (
            <CaseFork
              base={preview.saved}
              assets={assets}
              workspace={workspace}
              discard={() => fork(false)}
            />
          )
        ) : (
          <>
            <strong>Execution bundles</strong>
            <p>
              Review inputs before each run. Downloads contain the full files.
              Use only non-sensitive test data.
            </p>
            <label>
              Recipe
              <select
                value={recipe}
                disabled={busy}
                onChange={(e) => {
                  reset()
                  choose(e.target.value as Recipe)
                }}
              >
                <option value="cmp">Compare two files</option>
                <option value="sort">Sort lines</option>
                <option value="filter">Test a shell filter</option>
              </select>
            </label>
            <p>
              From /work · {paths.join(' and ')}
              <br />
              Printable ASCII with LF line endings · 64 KiB total
            </p>
            <button disabled={busy} onClick={() => review('project')}>
              Review files
            </button>
            <button disabled={busy} onClick={() => review('example')}>
              Load example
            </button>
            <label>
              Inspect bundle
              <input
                ref={picker}
                disabled={busy}
                type="file"
                accept=".json,application/json"
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  if (file) void review(file)
                }}
              />
            </label>
            {preview && (
              <div className="case-details">
                <b>Offline guest · /work · LC_ALL=C</b>
                <code>{recipeArgv(recipe).join(' ')}</code>
                {recipe === 'filter' && (
                  <p>
                    Running executes filter.sh in a new offline Linux guest.
                    Only run scripts you trust. Expected output stays outside
                    the guest.
                  </p>
                )}
                {preview.files.map(({ path, bytes }, index) => (
                  <div key={path}>
                    {path} · {bytes.length} bytes
                    <code>
                      {JSON.stringify(new TextDecoder().decode(bytes))}
                    </code>
                    SHA-256 <code>{preview.digests[index]}</code>
                  </div>
                ))}
                {observed && recipe === 'filter' && (
                  <Difference
                    expected={preview.files[2]!.bytes}
                    actual={observed.stdout}
                  />
                )}
                {recipe === 'filter' &&
                  observed &&
                  observed.id === preview.saved?.id &&
                  observed.exitCode === 0 &&
                  !filterPasses(preview.files, observed) && (
                    <Reduction
                      files={preview.files}
                      stdout={observed.stdout}
                      assets={assets}
                    />
                  )}
                {observed && recipe === 'sort' && (
                  <div>
                    Sorted output
                    <code>{new TextDecoder().decode(observed.stdout)}</code>
                  </div>
                )}
                <details>
                  <summary>Build and result details</summary>
                  Guest SHA-256 <code>{GUEST_BUILD}</code>
                  {preview.saved && (
                    <>
                      Bundle ID <code>{preview.saved.id}</code>
                      Recorded exit {preview.saved.exitCode}
                      {recipe !== 'cmp' && (
                        <>
                          {' '}
                          · Output SHA-256{' '}
                          <code>{preview.saved.outputSha256}</code>
                        </>
                      )}
                    </>
                  )}
                </details>
              </div>
            )}
            <p role="status">{message}</p>
            <div className="actions">
              <button
                aria-label="Close bundles"
                onClick={() => dialog.current?.close()}
              >
                {busy ? 'Cancel' : 'Close'}
              </button>
              {preview?.text && (
                <button disabled={busy} onClick={() => download(preview.text!)}>
                  Download bundle
                </button>
              )}
              {recipe === 'cmp' &&
                preview?.sample &&
                preview.saved &&
                observed?.exitCode === 1 &&
                observed.id === preview.saved.id && (
                  <button onClick={() => fork(true)}>
                    Try scripted repair
                  </button>
                )}
              {recipe === 'filter' &&
                preview?.saved &&
                observed &&
                observed.id === preview.saved.id &&
                !filterPasses(preview.files, observed) && (
                  <button onClick={() => fork(true)}>Fork to fix</button>
                )}
              {preview && (
                <button className="primary" disabled={busy} onClick={run}>
                  {recipe === 'filter'
                    ? 'Run reviewed script'
                    : preview.saved
                      ? 'Run again'
                      : 'Run in fresh guest'}
                </button>
              )}
            </div>
          </>
        )}
      </dialog>
    </>
  )
}
