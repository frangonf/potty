import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  deriveArtifact,
  type Artifact,
  type WorkFile,
} from '@potty/session/environment'
import { message, size, type Source } from './reviews.ts'
import { downloadReview } from './tools.ts'
import { Modal, Problem, Tool } from './ui.tsx'

export function ReviewCopy({
  source,
  signal,
  changed,
  binary,
  close,
}: {
  source: Source
  signal: AbortSignal
  changed: WorkFile[]
  binary: WorkFile[]
  close: () => void
}) {
  const [picked, choose] = useState<string[]>([])
  const [copy, show] = useState<Artifact>()
  const [error, fail] = useState('')
  const [busy, work] = useState(false)
  const pending = useRef<AbortController | undefined>(undefined)
  const ready = useRef<HTMLParagraphElement>(null)
  const choices = useRef<HTMLFieldSetElement>(null)
  const seen = useRef(false)
  useLayoutEffect(() => {
    if (copy) ready.current?.focus()
    else if (seen.current)
      choices.current?.querySelector<HTMLInputElement>('input:checked')?.focus()
    seen.current = Boolean(copy)
  }, [copy])
  useEffect(() => {
    signal.addEventListener('abort', close, { once: true })
    if (signal.aborted) close()
    return () => {
      signal.removeEventListener('abort', close)
      pending.current?.abort()
    }
  }, [signal, close])

  async function create() {
    if (busy || !picked.length || source.metadata.visibility === 'private')
      return
    const owner = new AbortController()
    pending.current = owner
    const lifetime = AbortSignal.any([owner.signal, signal])
    work(true)
    fail('')
    try {
      const payload = await deriveArtifact(
        source.artifact,
        changed.filter((file) => picked.includes(file.path)),
        lifetime,
      )
      if (!lifetime.aborted) show(payload)
    } catch (e) {
      if (!lifetime.aborted) fail(message(e))
    } finally {
      if (!lifetime.aborted) work(false)
    }
  }

  return (
    <Modal title="Save a runnable copy" close={close}>
      {copy ? (
        <>
          <p ref={ready} role="status" tabIndex={-1}>
            Ready to download · {size(copy.bytes.byteLength)} · {picked.length}{' '}
            saved {picked.length === 1 ? 'edit' : 'edits'}
          </p>
          <p>
            Use <strong>Open review</strong> on a Potty host with the matching
            runtime. Verify the SHA-256 with anyone you send the file to.
          </p>
          <code className="copy-digest">{copy.sha256}</code>
          <div className="actions">
            <button type="button" onClick={() => show(undefined)}>
              Change selection
            </button>
            <Tool
              className="primary"
              icon="down"
              label="Download copy"
              onClick={() => downloadReview(copy)}
            />
          </div>
        </>
      ) : (
        <>
          <p>
            Choose edits from the displayed changes. The .potty file includes
            the original app with these files replaced. It opens as an
            unpublished review with a fresh guest.
          </p>
          <fieldset ref={choices} className="copy-files" disabled={busy}>
            <legend>Saved edits</legend>
            {changed.map((file) => (
              <label key={file.path}>
                <input
                  type="checkbox"
                  aria-label={'Include ' + file.path}
                  checked={picked.includes(file.path)}
                  onChange={(e) => {
                    const checked = e.currentTarget.checked
                    choose((old) =>
                      checked
                        ? [...old, file.path]
                        : old.filter((path) => path !== file.path),
                    )
                    fail('')
                  }}
                />
                <bdi>{file.path}</bdi>
                <small>
                  {binary.includes(file) ? 'Binary · ' : ''}
                  {file.bytes.byteLength
                    ? size(file.bytes.byteLength)
                    : 'Empty'}
                </small>
              </label>
            ))}
          </fieldset>
          <p className="notice">
            Check for secrets before sharing. Unsaved drafts, running processes,
            database changes and network grants stay here. Compiled frontend
            files keep their original build.
          </p>
          {error && <Problem text={error} />}
          <div className="actions">
            <button type="button" onClick={close}>
              Cancel
            </button>
            <button
              type="button"
              disabled={busy || !picked.length}
              onClick={() => void create()}
              className="primary"
            >
              {busy ? 'Creating…' : 'Create file'}
            </button>
          </div>
        </>
      )}
    </Modal>
  )
}
