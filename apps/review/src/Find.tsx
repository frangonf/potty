import { useEffect, useRef, useState, type FormEvent } from 'react'
import {
  localSource,
  reviewLink,
  revision,
  size,
  message,
  read,
  type Config,
  type Source,
} from './reviews.ts'
import { Tool, Problem } from './ui.tsx'

// Selecting a file never publishes or starts it. In a running workspace
// the second review needs its own explicit decision after inspection.
export function Find({
  config,
  secondary = false,
  choose,
}: {
  config: Config
  secondary?: boolean
  choose: (source: Source) => void
}) {
  const [input, edit] = useState('')
  const [preview, set] = useState<Source>()
  const [error, fail] = useState('')
  const [loading, busy] = useState(false)
  const file = useRef<HTMLInputElement>(null)
  const life = useRef(new AbortController())
  useEffect(() => () => life.current.abort(), [])
  async function inspect(selected?: File) {
    const signal = life.current.signal
    busy(true)
    set(undefined)
    fail('')
    try {
      let next: Source
      if (selected) {
        edit('')
        next = await localSource(config, selected, signal)
      } else {
        const { id, href } = reviewLink(input)
        if (!secondary) {
          location.assign(href)
          return
        }
        next = await read(config, id, signal)
      }
      signal.throwIfAborted()
      if (secondary) set(next)
      else choose(next)
    } catch (error) {
      if (!signal.aborted) fail(message(error))
    } finally {
      if (!signal.aborted) busy(false)
    }
  }
  function submit(e: FormEvent) {
    e.preventDefault()
    if (loading) return
    if (preview) choose(preview)
    else if (!config.fileOnly && input.trim()) void inspect()
  }
  return (
    <form className="find" onSubmit={submit}>
      {!config.fileOnly && (
        <label>
          Review link or ID
          <input
            type="text"
            autoComplete="off"
            disabled={loading}
            placeholder={location.origin + '/?review=…'}
            value={input}
            onChange={(event) => {
              edit(event.target.value)
              set(undefined)
              fail('')
            }}
          />
        </label>
      )}
      <input
        type="file"
        accept=".potty"
        aria-label="Review file"
        hidden
        ref={file}
        disabled={loading}
        onChange={(event) => {
          const selected = event.currentTarget.files?.[0]
          event.currentTarget.value = ''
          if (selected) void inspect(selected)
        }}
      />
      {preview && (
        <div className="inspection">
          <strong>{revision(preview.metadata)}</strong>
          <p>
            {preview.manifest.runtime} · {preview.manifest.memoryMiB} MiB ·{' '}
            {size(preview.metadata.bytes)} · Offline guest
          </p>
          {Object.entries(preview.manifest.services)
            .filter(([id]) => id !== preview.manifest.development)
            .map(([id, item]) => (
              <code key={id}>{item.argv.join(' ')}</code>
            ))}
          <p className="notice">
            {preview.metadata.visibility === 'local'
              ? 'This file has no verified publisher. Treat its code as untrusted.'
              : 'This runs untrusted PR code.'}{' '}
            Use test data and keep secrets out.
          </p>
        </div>
      )}
      {error && <Problem text={error} />}
      <div className="actions">
        <Tool
          label="Open file"
          icon="files"
          className={config.fileOnly && !preview ? 'primary' : undefined}
          disabled={loading}
          onClick={() => file.current?.click()}
        />
        {(!config.fileOnly || preview) && (
          <button
            type="submit"
            disabled={loading || (!preview && !input.trim())}
            className="primary"
          >
            {loading
              ? 'Inspecting…'
              : preview
                ? 'Start second review'
                : 'Inspect review'}
          </button>
        )}
        {config.fileOnly && loading && <span role="status">Inspecting…</span>}
      </div>
      <p className="file-hint">
        Open a .potty file up to 64 MiB.{' '}
        {config.fileOnly
          ? 'This offline kit reads the file in your browser without uploading it.'
          : 'It stays in this tab unless you explicitly share data.'}
      </p>
    </form>
  )
}
