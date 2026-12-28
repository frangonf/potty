import React, { useEffect, useRef, useState } from 'react'
import {
  GUEST_BUILD,
  validatePaths,
  type WorkFile,
} from '../../../packages/protocol/src/files.ts'
import {
  deleteProject,
  loadProject,
  savedNames,
  saveProject,
  type Revision,
  type SavedProject,
} from './saves.ts'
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
  const [review, setReview] = useState<WorkFile[]>()
  const [names, setNames] = useState<string[]>([])
  const [selected, select] = useState<SavedProject>()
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
    setReview(await workspace.readWorkFiles!(requested))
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
    select(undefined)
    status(`Saved ${saved.name} · revision ${saved.revision}`)
  }

  async function applyAction() {
    if (!selected) return
    const { source, files } = selected
    if (action === 'delete') {
      await deleteProject(source)
      if (current?.id === source.id) revisions.delete(workspace)
      setNames(names.filter((n) => n !== source.name))
      select(undefined)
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
                <FileList files={review} />
                {overwrite && (
                  <p>
                    This replaces revision {current.revision}. Omitted files
                    will be removed from the saved copy.
                  </p>
                )}
                <div className="actions">
                  <button onClick={() => setReview(undefined)}>Edit</button>
                  <button
                    className="primary"
                    onClick={() => perform(() => save(name, review))}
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
                select(undefined)
                confirm(undefined)
                void perform(async () => {
                  if (!title) return
                  const record = await loadProject(title)
                  select(record)
                  status(record.error ?? '')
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
            <p>Revision {selected.source.revision}</p>
            {selected.files && <FileList files={selected.files} />}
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
                Delete the saved copy of {selected.source.name}? This cannot be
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
                  <button onClick={() => confirm('delete')}>Delete</button>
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
