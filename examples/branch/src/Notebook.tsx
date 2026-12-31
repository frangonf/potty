import React, { useEffect, useState } from 'react'

type Entries = { notes: { id: number; text: string }[]; server: string }
type Failure = {
  message: string
  invalid?: boolean
  retry?: 'Retry' | 'Refresh entries'
}
const limit = 200

function Ridge() {
  return (
    <svg viewBox="0 0 280 112" aria-hidden="true">
      <defs>
        <path
          id="pine"
          d="M0 0 -6 15 -3 14 -10 26 -6 25 -14 40 -9 38 -17 53 -2 50 -2 59 2 59 2 50 16 53 9 39 13 40 6 25 10 26 3 14 6 15Z"
        />
      </defs>
      <circle cx="185" cy="46" r="32" fill="#edac63" />
      <path
        d="M56 96 107 46 128 57 155 32 197 61 214 48 271 96Z"
        fill="#b9ccba"
      />
      <path
        d="M89 64 107 46 128 57 155 32 199 63 161 48 166 57 153 49 131 68 135 59 123 67 106 54Z"
        fill="#fffdf5"
      />
      <path
        d="M30 105 93 71 120 79 156 53 202 81 232 67 280 103V112H30Z"
        fill="#7ea294"
      />
      <path d="M0 112Q60 78 102 87T185 90Q229 67 280 91V112Z" fill="#47796a" />
      <path d="M34 112Q112 109 211 88L280 104V112Z" fill="#d9e3ce" />
      <path
        d="M88 30q6-1 9 4 2-6 8-7m8-9q5-1 7 3 2-4 6-5"
        stroke="#254e41"
        strokeWidth="2"
        strokeLinecap="round"
        fill="none"
      />
      <g fill="#275f4f">
        <use href="#pine" transform="translate(61 54) scale(.8)" />
        <use href="#pine" transform="translate(87 63) scale(.49)" />
        <use href="#pine" transform="translate(202 60) scale(.8)" />
        <use href="#pine" transform="translate(247 20) scale(1.35)" />
      </g>
      <g fill="#163f36">
        <path d="M0 112Q56 90 121 112ZM136 112Q219 83 280 83V112Z" />
        <use href="#pine" transform="translate(34 70) scale(.65)" />
        <use href="#pine" transform="translate(224 36) scale(1.15)" />
        <use href="#pine" transform="translate(263 49)" />
      </g>
    </svg>
  )
}

export function Notebook({
  Title,
  live = false,
}: {
  Title: React.ComponentType
  live?: boolean
}) {
  const [data, setData] = useState<Entries>()
  const [draft, setDraft] = useState('')
  const [error, setError] = useState<Failure>()
  const [busy, setBusy] = useState<'loading' | 'saving' | null>('loading')

  async function load(text?: string) {
    setBusy(text ? 'saving' : 'loading')
    setError(undefined)
    try {
      const response = await fetch(
        '/api/notes',
        text ? { method: 'POST', body: JSON.stringify({ text }) } : undefined,
      )
      if (!response.ok) {
        if (text && response.status >= 400 && response.status < 500) {
          setError({
            message: (await response.text()) || 'Could not add this entry.',
            invalid: response.status === 400,
          })
          return
        }
        throw Error()
      }
      const result: Entries = await response.json()
      if (
        typeof result?.server !== 'string' ||
        !Array.isArray(result.notes) ||
        !result.notes.every(
          (note) => Number.isInteger(note?.id) && typeof note.text === 'string',
        )
      )
        throw Error()
      setData(result)
      if (text) setDraft('')
    } catch {
      // A lost response may follow a committed write. Only retry reads.
      setError(
        text
          ? {
              message:
                'Save unconfirmed. Check the entries before adding again.',
              retry: 'Refresh entries',
            }
          : { message: 'Could not load notes.', retry: 'Retry' },
      )
    } finally {
      setBusy(null)
    }
  }

  useEffect(() => void load(), [])
  const blocked = Boolean(busy || error?.retry)
  const invalid = Boolean(error?.invalid)
  const count = data?.notes.length ?? 0
  const entries = count === 1 ? '1 entry' : count + ' entries'
  const remaining = limit - draft.length
  return (
    <main>
      <header>
        <Title />
        <Ridge />
      </header>
      <form
        aria-busy={Boolean(busy)}
        onSubmit={(event) => {
          event.preventDefault()
          if (!blocked && draft) void load(draft)
        }}
      >
        <input
          name="text"
          aria-label="Note"
          aria-describedby={invalid ? 'limit error' : 'limit'}
          aria-invalid={invalid}
          placeholder="Write a note…"
          required
          maxLength={limit}
          readOnly={busy === 'saving'}
          value={draft}
          onChange={(event) => {
            if (error && !error.retry) setError(undefined)
            setDraft(event.target.value)
          }}
        />
        <button disabled={blocked}>
          <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
            <path
              d="M9 3v12M3 9h12"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
            />
          </svg>
          Add
        </button>
      </form>
      {error && (
        <div className="failure">
          <span id="error" role="alert">
            {error.message}
          </span>
          {error.retry && (
            <button type="button" onClick={() => void load()}>
              {error.retry}
            </button>
          )}
        </div>
      )}
      <div className="ledger">
        <span role="status">
          {busy === 'saving'
            ? 'Saving…'
            : busy === 'loading'
              ? 'Loading notes…'
              : data && entries}
        </span>
        <span id="limit" className={remaining <= 20 ? 'near' : ''}>
          {draft.length} / {limit}
          <span className="reader"> characters</span>
        </span>
        <span className="reader" aria-live="polite">
          {remaining <= 10 &&
            (remaining ? remaining + ' left' : 'Character limit reached')}
        </span>
      </div>
      {data && (
        <>
          {count ? (
            <ul role="list">
              {data.notes.map((note) => (
                <li key={note.id}>{note.text}</li>
              ))}
            </ul>
          ) : (
            <p>No entries yet.</p>
          )}
          <footer>
            <svg
              width="16"
              height="16"
              viewBox="0 0 16 16"
              aria-hidden="true"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.3"
            >
              <ellipse cx="8" cy="3.5" rx="5.5" ry="2" />
              <path d="M2.5 3.5v9c0 2.7 11 2.7 11 0v-9M2.5 8c0 2.7 11 2.7 11 0" />
            </svg>
            {data.server}
            {live && ' · Vite'}
          </footer>
        </>
      )}
    </main>
  )
}
