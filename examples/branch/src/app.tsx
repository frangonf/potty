import React, { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'

type Notes = { notes: { id: number; text: string }[]; server: string }

function App() {
  const [data, setData] = useState<Notes>()
  const [error, setError] = useState('')
  async function load(init?: RequestInit) {
    const response = await fetch('/api/notes', init)
    if (!response.ok) return setError(await response.text())
    setError('')
    setData(await response.json())
  }
  useEffect(() => void load(), [])
  function add(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const text = String(new FormData(form).get('text'))
    form.reset()
    void load({ method: 'POST', body: JSON.stringify({ text }) })
  }
  return (
    <main>
      <h1>Field notes</h1>
      <form onSubmit={add}>
        <input name="text" aria-label="Note" required maxLength={200} />
        <button>Add</button>
      </form>
      {error && <p role="alert">{error}</p>}
      {data ? (
        <ul>
          {data.notes.map((note) => (
            <li key={note.id}>{note.text}</li>
          ))}
        </ul>
      ) : (
        <p>Waiting for the server…</p>
      )}
      <footer>{data?.server}</footer>
    </main>
  )
}
createRoot(document.querySelector('#root')!).render(<App />)
