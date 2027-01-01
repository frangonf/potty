import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import {
  filePatch,
  type Environment,
  type WorkFile,
} from '@potty/session/environment'
import { message, short, type Source } from './reviews.ts'
import { ReviewCopy } from './ReviewCopy.tsx'
import { download, writeText } from './tools.ts'
import { Problem, Tool } from './ui.tsx'
import {
  equal,
  fitsEditor,
  inspectFile,
  patchPages,
  savedChanges,
} from './edits.ts'

export function Editor({
  env,
  visible,
  notifyDirty,
}: {
  env: Environment
  visible: boolean
  notifyDirty: (dirty: boolean) => void
}) {
  const [files, update] = useState<WorkFile[]>([])
  const [path, select] = useState(env.manifest.editable[0])
  const [draft, edit] = useState('')
  const [recovery, keep] = useState<{ path: string; text: string }>()
  const [changed, setChanged] = useState(false)
  const [operation, working] = useState<'reading' | 'saving'>()
  const busy = operation !== undefined
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const upload = useRef<HTMLInputElement>(null)
  const editor = useRef<HTMLTextAreaElement>(null)
  const mounted = useRef(false)
  const current = files.find((file) => file.path === path)
  const source = useMemo(() => current && inspectFile(current.bytes), [current])
  const dirty = (value: boolean) => {
    setChanged(value)
    notifyDirty(value)
  }
  function show(entry: WorkFile) {
    select(entry.path)
    dirty(false)
    setError('')
    setNotice('')
    edit(inspectFile(entry.bytes).text ?? '')
  }
  async function run(
    action: () => Promise<void>,
    step: 'reading' | 'saving' = 'reading',
  ) {
    if (busy) return
    working(step)
    setError('')
    setNotice('')
    try {
      await action()
    } catch (e) {
      if (step === 'saving' && mounted.current)
        dirty(editor.current?.value !== source?.text)
      setError(message(e))
    } finally {
      working(undefined)
    }
  }
  function load() {
    return run(async () => {
      const values = await env.files()
      if (!mounted.current) return
      update(values)
      const entry = values.find((f) => f.path === path) ?? values[0]
      if (entry) {
        remember()
        show(entry)
      }
    })
  }
  // Disable the old selection before the editor paints again. A late
  // automatic refresh must never overwrite the first keystroke.
  useLayoutEffect(() => {
    mounted.current = true
    if (visible && !changed && !busy) void load()
    return () => {
      mounted.current = false
    }
  }, [visible])
  async function save() {
    if (!current || !path || busy || !changed) return
    const bytes = writeText(draft, current.bytes)
    const actual = await env.files()
    const old = actual.find((f) => f.path === path)
    if (!old || !equal(old.bytes, current.bytes))
      throw Error(
        'This file changed in the guest. Download your draft or reload the file before saving.',
      )
    const next = actual.map((entry) =>
      entry === old ? { path, bytes } : entry,
    )
    if (next.reduce((n, f) => n + f.bytes.byteLength, 0) > 1048576)
      throw Error('Keep selected files under 1 MiB together.')
    await env.write(path, bytes)
    if (!mounted.current) return
    update(next)
    if (recovery?.path === path) keep(undefined)
    // Saving a snapshot must not mark later keystrokes as saved. The
    // textarea stays focused and editable while this write is in flight.
    const pending = editor.current?.value !== draft
    dirty(pending)
    if (!pending) setNotice('Saved ' + path)
  }
  function change(text: string) {
    if (!fitsEditor(text)) {
      setError(
        'Use the shell for edits over 20,000 lines. Selected files must fit in 1 MiB.',
      )
      return
    }
    edit(text)
    dirty(operation === 'saving' || text !== source?.text)
    setError('')
    setNotice('')
  }
  function remember() {
    if (changed && path) keep({ path, text: draft })
  }
  function replace(bytes: Uint8Array) {
    const next = inspectFile(bytes)
    if (next.kind !== 'text')
      throw Error('Choose a UTF-8 text file with at most 20,000 lines.')
    if (next.text !== draft) remember()
    change(next.text)
  }
  if (!path)
    return (
      <p className="empty">
        The project has no selected files. Use the shell to explore the guest
        filesystem.
      </p>
    )
  return (
    <section className="editor pane-content">
      <div className="subbar">
        <select
          aria-label="Selected file"
          disabled={changed || busy}
          value={path}
          onChange={(event) =>
            show(files.find((file) => file.path === event.target.value)!)
          }
        >
          {files.map((file) => (
            <option key={file.path}>{file.path}</option>
          ))}
        </select>
        <Tool
          className="push accent"
          disabled={!changed || busy}
          label="Save file"
          onClick={() => void run(save, 'saving')}
        />
      </div>
      {error && <Problem text={error} onClose={() => setError('')} />}
      {recovery?.path === path && (
        <div className="subbar">
          <span>Earlier draft available</span>
          <button
            type="button"
            className="push"
            disabled={busy || source?.kind !== 'text'}
            onClick={() => {
              keep(changed ? { path, text: draft } : undefined)
              change(recovery.text)
            }}
          >
            Restore draft
          </button>
          <button
            type="button"
            onClick={() =>
              download(path.split('/').at(-1)! + '.draft.txt', recovery.text)
            }
          >
            Download draft
          </button>
        </div>
      )}
      {!current ? (
        <p className="empty">
          {busy ? 'Reading guest files…' : 'No file loaded.'}
        </p>
      ) : source?.kind !== 'text' ? (
        <p className="empty">
          {source?.kind === 'binary'
            ? 'This file is binary. Download it to inspect the saved bytes.'
            : 'This file exceeds 20,000 lines. Edit it in the shell or download it.'}
        </p>
      ) : (
        <textarea
          ref={editor}
          aria-label="File contents"
          spellCheck={false}
          autoCorrect="off"
          autoCapitalize="off"
          autoComplete="off"
          value={draft}
          disabled={!current || operation === 'reading'}
          aria-busy={busy}
          onKeyDown={(event) => {
            if ((event.ctrlKey || event.metaKey) && event.key === 's') {
              event.preventDefault()
              void run(save, 'saving')
            }
          }}
          onChange={(event) => change(event.target.value)}
        />
      )}
      <div className="subbar editor-info">
        <span role="status">
          {busy
            ? 'Working…'
            : changed
              ? 'Unsaved draft'
              : notice || 'Guest file'}
        </span>
        <div className="controls push">
          <Tool
            label="Reload file"
            compact
            icon="refresh"
            disabled={busy}
            onClick={() => void load()}
          />
          <Tool
            label="Use original file"
            compact
            icon="reset"
            disabled={source?.kind !== 'text' || busy}
            onClick={() =>
              void run(async () => {
                replace(env.original().find((f) => f.path === path)!.bytes)
              })
            }
          />
          <Tool
            label="Load file"
            icon="share"
            compact
            disabled={source?.kind !== 'text' || busy}
            onClick={() => upload.current?.click()}
          />
          <input
            hidden
            ref={upload}
            type="file"
            aria-label="Upload a replacement draft"
            onChange={(event) => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (file)
                void run(async () => {
                  if (file.size > 1048576)
                    throw Error('Select a file up to 1 MiB.')
                  const bytes = new Uint8Array(await file.arrayBuffer())
                  if (mounted.current) replace(bytes)
                })
            }}
          />
          <Tool
            label="Download file"
            icon="down"
            compact
            disabled={!current || busy}
            onClick={() =>
              void run(async () => {
                if (current)
                  download(
                    path.split('/').at(-1)! +
                      (source?.kind === 'binary' ? '.bin' : '.txt'),
                    changed ? writeText(draft, current.bytes) : current.bytes,
                  )
              })
            }
          />
        </div>
      </div>
      <p className="footnote">
        Only saved guest files go into a patch or fork.{' '}
        {env.mode === 'development'
          ? 'Vite watches frontend modules.'
          : 'Restart the service to apply server edits.'}
      </p>
    </section>
  )
}

function Patch({ patch }: { patch: string }) {
  const [page, select] = useState(0)
  const pages = useMemo(() => patchPages(patch), [patch])
  const index = Math.min(page, pages.length - 1)
  const start = pages[index]!
  const body = patch.slice(start, pages[index + 1])
  const continued = start > 0 && patch[start - 1] !== '\n'
  return (
    <>
      {pages.length > 1 && (
        <div className="subbar">
          <span role="status">
            Page {index + 1} of {pages.length} · Export includes all pages
          </span>
          <button
            type="button"
            className="push"
            disabled={!index}
            onClick={() => select(index - 1)}
          >
            Previous page
          </button>
          <button
            type="button"
            disabled={index + 1 === pages.length}
            onClick={() => select(index + 1)}
          >
            Next page
          </button>
        </div>
      )}
      <pre key={index} aria-label="Patch" tabIndex={0}>
        {body
          .replace(/\n$/, '')
          .split('\n')
          .map((line, i) => {
            const prefix =
              !i && continued
                ? patch[patch.lastIndexOf('\n', start - 1) + 1]
                : line[0]
            return (
              <span
                key={i}
                className={
                  prefix === '+' ? 'addition' : prefix === '-' ? 'deletion' : ''
                }
              >
                {line}
              </span>
            )
          })}
      </pre>
    </>
  )
}

function BinaryFiles({ files }: { files: WorkFile[] }) {
  const [path, select] = useState(files[0]!.path)
  const current = files.find((f) => f.path === path) ?? files[0]!
  return (
    <div className="subbar">
      <span>
        Excluded from text patch · {files.length} binary{' '}
        {files.length === 1 ? 'change' : 'changes'}
      </span>
      <select
        aria-label="Changed binary file"
        value={current.path}
        onChange={(e) => select(e.currentTarget.value)}
      >
        {files.map((file) => (
          <option key={file.path}>{file.path}</option>
        ))}
      </select>
      <button
        type="button"
        onClick={() =>
          download(current.path.split('/').at(-1)! + '.bin', current.bytes)
        }
      >
        Download binary
      </button>
    </div>
  )
}

export function Changes({
  env,
  source,
}: {
  env: Environment
  source?: Source
}) {
  const [copy, saving] = useState(false)
  const close = useCallback(() => saving(false), [])
  const available =
    source &&
    source.metadata.visibility !== 'private' &&
    source.artifact.sha256 === env.sha256
  const [version, refresh] = useState(0)
  const [changes, show] = useState<ReturnType<typeof savedChanges>>()
  const patch = changes?.patch
  const [error, setError] = useState('')
  useEffect(() => {
    let live = true
    setError('')
    show(undefined)
    void env
      .files()
      .then((files) => {
        if (live) show(savedChanges(env.original(), files, filePatch))
      })
      .catch((e) => {
        if (live) setError(message(e))
      })
    return () => {
      live = false
    }
  }, [env, version])
  return (
    <section className="changes pane-content">
      <div className="subbar">
        <span>Saved changes</span>
        <Tool
          className="push"
          label="Refresh changes"
          icon="refresh"
          compact
          onClick={() => refresh((n) => n + 1)}
        />
        {available && (
          <Tool
            label="Save copy"
            icon="files"
            disabled={!changes?.changed.length || env.state !== 'ready'}
            onClick={() => saving(true)}
          />
        )}
        <Tool
          className="accent"
          label="Export patch"
          icon="down"
          disabled={!patch}
          onClick={() =>
            download('potty-' + short(env.sha256) + '.patch', patch!)
          }
        />
      </div>
      {available && copy && changes && (
        <ReviewCopy
          signal={env.signal}
          source={source}
          changed={changes.changed}
          binary={changes.binary}
          close={close}
        />
      )}
      {!!changes?.binary.length && <BinaryFiles files={changes.binary} />}
      {error ? (
        <Problem text={error} />
      ) : !patch ? (
        <p className="empty">
          {patch === undefined
            ? 'Reading files…'
            : changes?.binary.length
              ? 'No selected text changes to export.'
              : 'No changes to the selected files.'}
        </p>
      ) : (
        <Patch patch={patch} />
      )}
      <p className="footnote">
        This patch covers selected text files relative to the project’s guest
        directory. Review it before applying.
      </p>
    </section>
  )
}
