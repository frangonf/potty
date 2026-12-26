import React, { useEffect, useRef, useState } from 'react'
import {
  GUEST_BUILD,
  validatePaths,
  type WorkFile,
} from '../../../packages/protocol/src/files.ts'
import {
  REVISION_LIMIT,
  deleteProject,
  loadHistory,
  savedNames,
  saveProject,
  type Revision,
  type SavedProject,
} from './saves.ts'
import { fileChanges } from './file-changes.ts'
import type { AnyWorkspace } from './types.ts'

type Props = {
  workspace: AnyWorkspace
  restore(files: WorkFile[]): Promise<AnyWorkspace>
}

// Keep the base revision through a dashboard remount or a host handoff.
const revisions = new WeakMap<AnyWorkspace, Revision>()
const actions = {
  delete: 'Delete permanently',
  fork: 'Create fork',
  restore: 'Replace guest',
}

function storageError(error: Error) {
  if (!(error instanceof DOMException)) return error.message
  if (error.name === 'QuotaExceededError')
    return 'Storage quota exceeded. Free some space and try again.'
  if (error.name === 'ConstraintError')
    return 'Name already in use. Choose another or restore the existing workspace.'
  return 'Browser storage unavailable. Check site permissions.'
}

function FileList({ files }: { files: WorkFile[] }) {
  const size = files.reduce((total, f) => total + f.bytes.length, 0)
  return (
    <div className="file-list">
      <strong>
        {files.length} {files.length === 1 ? 'file' : 'files'} ·{' '}
        {size.toLocaleString()} bytes
      </strong>
      <span title={GUEST_BUILD}>Guest {GUEST_BUILD.slice(0, 10)}</span>
      <ul>
        {files.map(({ path, bytes }) => (
          <li key={path}>
            <code>{path}</code>
            <span>{bytes.length.toLocaleString()} B</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

function preview(bytes: Uint8Array) {
  if (bytes.length > 4096) return bytes.length.toLocaleString() + ' bytes'
  try {
    const text = new TextDecoder('utf-8', {
      fatal: true,
      ignoreBOM: true,
    }).decode(bytes)
    if (
      !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(
        text,
      )
    )
      return JSON.stringify(text)
  } catch {
    // Invalid UTF-8 is still valid project data.
  }
  return 'Binary or control characters · ' + bytes.length + ' bytes'
}

function Changes({
  previous,
  files,
}: {
  previous: SavedProject
  files: WorkFile[]
}) {
  if (!previous.files)
    return <p>Previous revision unavailable for comparison.</p>
  const changes = fileChanges(previous.files, files)
  return (
    <div className="case-details">
      <strong>
        {changes.length ? 'Changes' : 'No changes'} since revision{' '}
        {previous.source.revision}
      </strong>
      {changes.map(({ path, before, after }) => (
        <details key={path}>
          <summary>
            {!before ? 'Added' : !after ? 'Removed' : 'Changed'} {path}
          </summary>
          {before && (
            <>
              Before<code>{preview(before)}</code>
            </>
          )}
          {after && (
            <>
              After<code>{preview(after)}</code>
            </>
          )}
        </details>
      ))}
    </div>
  )
}

export function SavedProjects({ workspace, restore }: Props) {
  const [open, show] = useState(false)
  if (!workspace.readWorkFiles) return null
  return (
    <>
      <button className="workspaces-button" onClick={() => show(true)}>
        Workspaces…
      </button>
      {open && (
        <BrowserSaves
          workspace={workspace}
          restore={restore}
          close={() => show(false)}
        />
      )}
    </>
  )
}

function BrowserSaves({
  workspace,
  restore,
  close,
}: Props & { close(): void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const current = revisions.get(workspace)
  const [name, setName] = useState(current?.name ?? '')
  const [paths, setPaths] = useState(current?.paths.join(', ') ?? '')
  const [review, setReview] = useState<{
    files: WorkFile[]
    previous?: SavedProject
  }>()
  const [names, setNames] = useState<string[]>([])
  const [history, setHistory] = useState<SavedProject[]>([])
  const [index, setIndex] = useState(0)
  const selected = history[index]
  const previous = history[index + 1]
  const [action, confirm] = useState<keyof typeof actions>()
  const [fork, setFork] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, status] = useState('')
  const overwrite = current?.name === name.trim()

  async function perform(task: () => Promise<void>) {
    setBusy(true)
    status('')
    try {
      await task()
    } catch (e) {
      status(storageError(e))
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    dialog.current?.showModal()
    void perform(async () => {
      const saved = await savedNames()
      setNames(saved)
      if (current && !saved.includes(current.name))
        status('Saved workspace missing. Storage may have been cleared.')
    })
  }, [])

  async function prepare() {
    const requested = paths.split(',').map((p) => p.trim())
    validatePaths(requested)
    const files = await workspace.readWorkFiles!(requested)
    const latest = overwrite ? (await loadHistory(current.name))[0] : undefined
    if (
      overwrite &&
      (latest?.source.id !== current.id ||
        latest.source.revision !== current.revision)
    )
      throw Error(
        'A different revision is current. Save under a new name or restore the latest revision.',
      )
    if (latest?.error) throw Error(latest.error)
    setReview({ files, previous: latest })
  }

  async function save(title: string, files: WorkFile[], isFork = false) {
    const saved = await saveProject(
      title.trim(),
      files,
      isFork ? undefined : current,
    )
    if (!isFork) {
      revisions.set(workspace, saved)
      setName(saved.name)
    }
    if (!names.includes(saved.name)) setNames([...names, saved.name].sort())
    setReview(undefined)
    setHistory([])
    status(`Saved ${saved.name} · revision ${saved.revision}`)
  }

  async function applyAction() {
    if (!selected) return
    const { source, files } = selected
    if (action === 'delete') {
      await deleteProject(source)
      if (current?.id === source.id) revisions.delete(workspace)
      setNames(names.filter((n) => n !== source.name))
      setHistory([])
      status('Deleted ' + source.name)
    } else if (action === 'fork' && files) {
      await save(fork, files, true)
    } else if (action === 'restore' && files) {
      const next = await restore(files)
      revisions.set(next, source)
      close()
    }
  }

  return (
    <dialog
      ref={dialog}
      aria-label="Browser workspaces"
      className="browser-saves"
      onCancel={(e) => {
        if (busy) e.preventDefault()
      }}
      onClose={close}
    >
      <strong>Browser workspaces</strong>
      <p>
        Only this browser profile and site can reopen these files. Clearing site
        data removes them. Keep secrets out of saves.
      </p>
      <fieldset disabled={busy}>
        {!selected && (
          <>
            <label>
              Workspace name
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="My project"
                maxLength={48}
                readOnly={!!review}
              />
            </label>
            <label>
              Files in /work
              <input
                value={paths}
                onChange={(e) => setPaths(e.target.value)}
                placeholder="main.c, src/util.c"
                readOnly={!!review}
              />
            </label>
            {review ? (
              <>
                <FileList files={review.files} />
                {review.previous && (
                  <Changes previous={review.previous} files={review.files} />
                )}
                <p>
                  Saving keeps the last {REVISION_LIMIT} revisions. Omitted
                  files can remain in older revisions.
                </p>
                <div className="actions">
                  <button onClick={() => setReview(undefined)}>Edit</button>
                  <button
                    className="primary"
                    onClick={() => perform(() => save(name, review.files))}
                  >
                    Save workspace
                  </button>
                </div>
              </>
            ) : (
              <>
                <p>
                  Stop writers first. Separate paths with commas. Up to 32 files
                  and 1 MiB total.
                </p>
                <button
                  className="primary"
                  disabled={!name.trim() || !paths.trim()}
                  onClick={() => perform(prepare)}
                >
                  Review files
                </button>
              </>
            )}
          </>
        )}
        {!review && (
          <label className="workspace-picker">
            Saved workspace
            <select
              disabled={!names.length}
              value={selected?.source.name ?? ''}
              onChange={(e) => {
                const title = e.target.value
                setHistory([])
                confirm(undefined)
                void perform(async () => {
                  if (!title) return
                  const records = await loadHistory(title)
                  setHistory(records)
                  setIndex(0)
                  status(records[0]?.error ?? '')
                })
              }}
            >
              <option value="">
                {names.length ? 'Select a workspace…' : 'No saved workspaces'}
              </option>
              {names.map((n) => (
                <option key={n}>{n}</option>
              ))}
            </select>
          </label>
        )}
        {selected && (
          <>
            <label>
              Saved revision
              <select
                value={selected.source.revision}
                onChange={(e) => {
                  const next = e.target.selectedIndex
                  setIndex(next)
                  confirm(undefined)
                  status(history[next]?.error ?? '')
                }}
              >
                {history.map(({ source }, i) => (
                  <option key={source.revision} value={source.revision}>
                    Revision {source.revision}
                    {i === 0 && ' · Latest'}
                  </option>
                ))}
              </select>
            </label>
            {index > 0 && (
              <p>
                Fork this revision or restore and save under a new name to keep
                editing.
              </p>
            )}
            {selected.files && <FileList files={selected.files} />}
            {selected.files && previous && (
              <Changes previous={previous} files={selected.files} />
            )}
            {action === 'restore' && (
              <p>
                Replace this guest? All its processes and unsaved files will be
                lost. A fresh offline guest will open with the saved files.
              </p>
            )}
            {action === 'fork' && (
              <label>
                Fork name
                <input
                  maxLength={48}
                  value={fork}
                  onChange={(e) => setFork(e.target.value)}
                />
              </label>
            )}
            {action === 'delete' && (
              <p>
                Delete all revisions of {selected.source.name}? This cannot be
                undone.
              </p>
            )}
            <div className="actions">
              {action ? (
                <>
                  <button onClick={() => confirm(undefined)}>Cancel</button>
                  <button
                    className={action === 'delete' ? 'danger' : 'primary'}
                    disabled={action === 'fork' && !fork.trim()}
                    onClick={() => perform(applyAction)}
                  >
                    {actions[action]}
                  </button>
                </>
              ) : (
                <>
                  {index === 0 && (
                    <button onClick={() => confirm('delete')}>Delete</button>
                  )}
                  {selected.files && (
                    <>
                      <button
                        onClick={() => {
                          setFork(selected.source.name.slice(0, 43) + ' copy')
                          confirm('fork')
                        }}
                      >
                        Fork
                      </button>
                      <button
                        className="primary"
                        onClick={() => confirm('restore')}
                      >
                        Restore
                      </button>
                    </>
                  )}
                </>
              )}
            </div>
          </>
        )}
      </fieldset>
      <div className="actions">
        <span role="status">{busy ? 'Working…' : message}</span>
        <button disabled={busy} onClick={() => dialog.current?.close()}>
          Done
        </button>
      </div>
    </dialog>
  )
}
