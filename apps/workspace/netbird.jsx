import React, { useEffect, useRef, useState } from 'react'
import { createGuest } from '@potty/session/guest'

export function NetbirdWorkspace({ Dashboard }) {
  const [active, setActive] = useState(null)
  const [loading, setLoading] = useState('')
  const [error, report] = useState('')
  const current = useRef(null)
  const secret = useRef(null)
  const server = useRef(null)
  const secure =
    isSecureContext &&
    window.top === window.self &&
    (location.protocol === 'https:' ||
      (location.protocol === 'http:' &&
        ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)))
  function close() {
    const guest = current.current
    current.current = null
    if (secret.current) secret.current.value = ''
    guest?.controller.abort()
    void guest?.workspace?.dispose()
    setActive(null)
    setLoading('')
    report('')
  }
  useEffect(() => {
    window.addEventListener('pagehide', close)
    return () => window.removeEventListener('pagehide', close)
  }, [])
  async function boot(netbird) {
    if (current.current) return
    const attempt = { controller: new AbortController() }
    current.current = attempt
    setLoading(
      netbird
        ? 'Joining NetBird and starting Linux…'
        : 'Starting Linux offline…',
    )
    report('')
    try {
      const workspace = await createGuest({
        assets: new URL('./potty/', import.meta.url).href,
        netbird,
        signal: attempt.controller.signal,
      })
      if (current.current !== attempt) return void workspace.dispose()
      attempt.workspace = workspace
      const id = await workspace.start()
      if (current.current === attempt)
        setActive({
          workspace,
          initial: { id, observe: false },
          privateNetwork: !!netbird,
        })
    } catch (e) {
      if (current.current !== attempt) return
      close()
      report(e.message)
    }
  }
  function submit(event) {
    event.preventDefault()
    if (!secure || current.current) return
    const setupKey = secret.current.value.trim()
    secret.current.value = ''
    void boot({ setupKey, managementURL: server.current.value.trim() })
  }
  if (active)
    return (
      <Dashboard
        {...active}
        leave={() => {
          if (
            window.confirm(
              'Stop this Linux guest and discard all sessions and files?',
            )
          )
            close()
        }}
      />
    )
  return (
    <div className="placeholder enrollment">
      <div>
        <div className="brand">
          <span className="mark">&gt;_</span> Potty <span>/</span> NetBird
        </div>
        <h1>Linux in this tab</h1>
        <p>
          Connect a temporary browser peer to your private network. All shells
          in this tab share its access.
        </p>
        {secure ? (
          <form autoComplete="off" onSubmit={submit}>
            <label>
              Management URL
              <input
                ref={server}
                type="url"
                required
                disabled={!!loading}
                spellCheck={false}
                defaultValue="https://api.netbird.io"
              />
            </label>
            <label>
              One-off setup key
              <input
                ref={secret}
                type="password"
                autoComplete="off"
                required
                disabled={!!loading}
                maxLength={64}
                placeholder="Paste an ephemeral peer key"
              />
            </label>
            <small>
              Verify the server above before joining. Use a restricted group.
              The key stays out of the shell and browser storage.
            </small>
            {!loading && (
              <button type="submit" className="primary">
                Join network
              </button>
            )}
          </form>
        ) : (
          <p role="alert">
            Open this page directly over HTTPS or localhost to join NetBird.
          </p>
        )}
        {loading ? (
          <button onClick={close}>Cancel</button>
        ) : (
          <button type="button" onClick={() => boot()}>
            Start offline
          </button>
        )}
        <p role="status">{error || loading}</p>
        <small>Reloading ends the guest and discards its files.</small>
      </div>
    </div>
  )
}
