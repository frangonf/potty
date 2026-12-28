import React, { useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { PottyPanel, useSessions } from '@potty/react'
import { createGuest, type WorkFile } from '@potty/session/guest'
import { hostWorkspace } from '@potty/session'
import { panelWorkspace } from './launch.ts'
import { Bundles } from './bundles.tsx'
import { SavedProjects } from './saved-projects.tsx'
import { NetbirdWorkspace, NetbirdStatus, networkLabel } from './netbird.tsx'
import * as config from './config.mjs'
import type { Event, LaunchOptions } from '@potty/session'
import type {
  Active,
  AnyWorkspace,
  DashboardProps,
  Selection,
} from './types.ts'

const { guestOptions, tools, pairing = false } = config
const offline =
  !pairing &&
  !guestOptions.distro &&
  !guestOptions.network &&
  !guestOptions.internet &&
  !guestOptions.proxy &&
  !guestOptions.netbird &&
  !guestOptions.iroh &&
  !guestOptions.tools?.length

function Dashboard({
  workspace,
  host,
  initial,
  leave,
  restore,
  privateNetwork,
  netbirdStatus,
}: DashboardProps) {
  const {
    sessions,
    error,
    history = [],
    project,
    sessionLimit = 4,
  } = useSessions(workspace, 800)
  const [selected, select] = useState<Selection | null | undefined>(initial)
  const [message, status] = useState('')
  const [busy, working] = useState(false)
  const launch = useRef<HTMLDialogElement | null>(null)
  const panels = useMemo(() => panelWorkspace(workspace), [workspace])
  useEffect(
    () => () => {
      void panels
        .discard()
        .catch((error) => console.error('Potty detach failed', error))
    },
    [panels],
  )
  const current = sessions.find((s) => s.id === selected?.id)
  const choose = (id: string, observe = false) => {
    status('Connecting…')
    select({ id, observe })
  }

  async function start(options?: LaunchOptions) {
    if (busy) return
    working(true)
    try {
      const id = await panels.start(options)
      if (!launch.current) return await panels.discard()
      choose(id)
      launch.current.close()
    } catch (e) {
      status(e.message)
    } finally {
      working(false)
    }
  }

  function handle(event: Event) {
    if (event.type === 'ready')
      status(
        event.readOnly
          ? 'Watching · input disabled'
          : 'Connected · PID ' + event.pid,
      )
    if (event.type === 'exit') {
      status(
        event.signal ? 'Signal ' + event.signal : 'Exited · ' + event.exitCode,
      )
      select((s) => (s && s.id === selected?.id ? { ...s, exited: true } : s))
    }
    if (event.type === 'error' || event.type === 'notice') status(event.message)
  }

  function run(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    try {
      const argv = JSON.parse(String(form.get('argv')))
      void start({ name: String(form.get('name')).trim(), argv })
    } catch {
      status('Use a JSON array with a program and its arguments.')
    }
  }
  const full = busy || sessions.length >= sessionLimit
  return (
    <>
      <header>
        <span className="mark">&gt;_</span>
        <strong>Potty</strong>
        <span className="slash">/</span>
        <span id="project">{project || 'Loading'}</span>
        <span className="spacer" />
        <span id="mode">
          {privateNetwork
            ? networkLabel(netbirdStatus)
            : host
              ? 'Connected host'
              : guestOptions.internet
                ? 'Alpine · host network'
                : 'Browser guest'}
        </span>
        {(isSecureContext || NETBIRD_BUILD) && (
          <button onClick={leave}>
            {host || privateNetwork
              ? 'Disconnect'
              : NETBIRD_BUILD
                ? 'Close guest'
                : 'Change backend'}
          </button>
        )}
        <button disabled={full} onClick={() => launch.current?.showModal()}>
          Run…
        </button>
        <button className="primary" disabled={full} onClick={() => start()}>
          ＋ New shell
        </button>
      </header>
      <main>
        <aside>
          <div className="label">
            Sessions {sessions.length} /{' '}
            {host ? (
              sessionLimit
            ) : (
              <select
                aria-label="Guest session limit"
                title="Changing the limit keeps existing sessions running"
                value={sessionLimit}
                onChange={(e) => {
                  const limit = Number(e.target.value)
                  void workspace
                    .setSessionLimit?.(limit)
                    .catch((e) => status(e.message))
                }}
              >
                {Array.from({ length: 8 }, (_, i) => (
                  <option key={i + 1} value={i + 1}>
                    {i + 1}
                  </option>
                ))}
              </select>
            )}
          </div>
          <nav aria-label="Sessions">
            {sessions.map((s) => (
              <button
                key={s.id}
                aria-current={selected?.id === s.id}
                onClick={() => {
                  // Only the host can have another controller. The tab owns
                  // its guest and the last poll can predate our detach.
                  if (selected?.id !== s.id) choose(s.id, host && s.attached)
                }}
              >
                {s.attached ? '●  ' : '○  '}
                {s.name}
                <small>
                  {s.task ? 'Task · ' : ''}
                  {s.attached ? 'Active' : 'Detached'} · {s.pid}
                  {s.observers ? ' · ' + s.observers + ' watching' : ''}
                </small>
              </button>
            ))}
          </nav>
          {restore && <SavedProjects workspace={workspace} restore={restore} />}
          {workspace.readWorkFiles && (
            <Bundles workspace={workspace} assets={guestOptions.assets} />
          )}
          {privateNetwork && (
            <NetbirdStatus status={netbirdStatus} workspace={workspace} />
          )}
          {!!history.length && (
            <div id="recent">
              <div className="label">Recent tasks</div>
              <div id="jobs">
                {history.slice(0, 5).map((job) => (
                  <div key={job.id}>
                    {job.name}
                    <small>
                      {job.signal
                        ? 'Signal ' + job.signal
                        : 'Exit ' + job.exitCode}
                    </small>
                  </div>
                ))}
              </div>
            </div>
          )}

          {!host && guestOptions.internet && (
            <div className="hint">
              <strong>Via host · HTTPS and ping</strong>
              <p>
                <code>ping -c 3 github.com</code>
              </p>
              <p>
                Try <code>curl https://api.github.com/zen</code>
              </p>
              <details>
                <summary>
                  Allowed sites ({guestOptions.internet.hosts.length})
                </summary>
                {guestOptions.internet.hosts.map((host) => (
                  <div key={host}>{host}</div>
                ))}
              </details>
            </div>
          )}
          <div className="hint">
            {host
              ? 'Detach to switch clients. A busy session opens read-only.'
              : workspace.readWorkFiles
                ? 'Save selected files from /work before reloading. Unsaved files and processes end with this tab.'
                : 'Sessions share a Linux guest. Closing or reloading this tab discards its files and processes.'}
          </div>
        </aside>
        <section>
          <div className="bar">
            <strong id="name">{current?.name || 'Workspace'}</strong>
            <span className="spacer" />
            {selected?.observe && current && !current.attached && (
              <button onClick={() => choose(current.id)}>Take control</button>
            )}
            {selected && (
              <button
                onClick={() => {
                  select(null)
                  status(selected.exited ? '' : 'Detached')
                }}
              >
                {selected.exited ? 'Dismiss' : 'Detach'}
              </button>
            )}
          </div>
          {selected ? (
            <PottyPanel
              workspace={panels}
              sessionId={selected.id}
              observe={selected.observe}
              onEvent={handle}
              style={{ flex: 1, minHeight: 0, padding: 4 }}
            />
          ) : (
            <div id="empty">
              <strong>Choose a session</strong>
              <p>Open a running shell or create a new one.</p>
            </div>
          )}
        </section>
      </main>
      <footer>
        <span role="status" id="message">
          {(error instanceof Error && error.message) || message}
        </span>
        <span className="spacer" />
        <span>React · Ghostty VT</span>
      </footer>
      <dialog ref={launch}>
        <form onSubmit={run}>
          <strong>Run a program</strong>
          <p>
            Use an installed executable and literal arguments. Keep secrets out
            of the command.
          </p>
          <label>
            Session name
            <input name="name" required maxLength={64} defaultValue="Task" />
          </label>
          <label>
            Arguments
            <input name="argv" required defaultValue='["/bin/sh","-i"]' />
          </label>
          {!host &&
            tools.map((tool) => (
              <button
                key={tool.name}
                type="button"
                disabled={busy}
                onClick={() => start(tool)}
              >
                {tool.name}
              </button>
            ))}
          <p role="status">{message}</p>
          <div className="actions">
            <button type="button" onClick={() => launch.current?.close()}>
              Cancel
            </button>
            <button className="primary" disabled={busy}>
              Run
            </button>
          </div>
        </form>
      </dialog>
    </>
  )
}

function App() {
  const [active, set] = useState<Active | null>(null)
  const [error, report] = useState('')
  const [loading, busy] = useState(!pairing)
  const guest = useRef<Active | null>(null)
  const remote = useRef<AnyWorkspace | null>(null)
  const [generation, replace] = useState(0)

  async function restore(files: WorkFile[]) {
    const previous = guest.current?.workspace
    if (!offline || !previous?.readWorkFiles || active?.workspace !== previous)
      throw Error('Restore requires an offline browser guest.')
    // Keep the old shell available if startup or mounting the files fails.
    const workspace = await createGuest({ ...guestOptions, workFiles: files })
    try {
      const id = await workspace.start()
      guest.current = { workspace }
      replace((n) => n + 1)
      set({ workspace, initial: { id, observe: false } })
    } catch (error) {
      await workspace.dispose()
      throw error
    }
    void previous
      .dispose()
      .catch(() => console.error('Could not close the previous guest'))
    return workspace
  }

  async function connect(link?: string | null, token?: string) {
    busy(true)
    report('')

    let workspace: AnyWorkspace | undefined
    try {
      if (link) {
        workspace = hostWorkspace(link)
        await workspace.list()
        remote.current = workspace
        set({ workspace, host: true })
      } else {
        if (!guest.current) {
          workspace = await createGuest(
            pairing
              ? {
                  ...guestOptions,
                  network: { kind: 'gateway', token: token ?? '' },
                }
              : offline
                ? { ...guestOptions, workFiles: [] }
                : guestOptions,
          )
          const id = await workspace.start()
          guest.current = { workspace, initial: { id, observe: false } }
        }
        set(guest.current)
        guest.current = { workspace: guest.current.workspace }
      }
    } catch (e) {
      await workspace?.dispose()
      report(e.message)
    } finally {
      busy(false)
    }
  }
  useEffect(() => {
    if (!pairing) void connect()
    const stop = () => {
      void guest.current?.workspace.dispose()
      void remote.current?.dispose()
    }
    window.addEventListener('pagehide', stop, { once: true })
    return () => window.removeEventListener('pagehide', stop)
  }, [])
  if (active)
    return (
      <Dashboard
        key={generation}
        {...active}
        restore={active.workspace.readWorkFiles ? restore : undefined}
        leave={async () => {
          if (remote.current) {
            await remote.current.dispose()
            remote.current = null
          }
          set(null)
        }}
      />
    )
  return (
    <div className="placeholder">
      <div>
        <h2>Potty workspace</h2>
        <p role="status">
          {error ||
            (loading ? 'Connecting…' : 'Choose where your sessions run.')}
        </p>
        {pairing && !guest.current ? (
          <form
            autoComplete="off"
            onSubmit={(e) => {
              e.preventDefault()
              const field = e.currentTarget.elements.namedItem(
                'pairing',
              ) as HTMLInputElement
              const token = field.value.trim()
              field.value = ''
              void connect(null, token)
            }}
          >
            <label>
              Private pairing token
              <input
                type="password"
                autoComplete="off"
                name="pairing"
                required
                pattern="[a-zA-Z0-9_-]{43}"
              />
            </label>
            <p>
              All processes in this guest can send requests to the configured
              model. Usage may incur charges.
            </p>
            <button className="primary" disabled={loading}>
              Connect browser guest
            </button>
          </form>
        ) : (
          <button
            className="primary"
            disabled={loading}
            onClick={() => connect()}
          >
            Browser guest
          </button>
        )}
        {isSecureContext && (
          <form
            autoComplete="off"
            onSubmit={(e) => {
              e.preventDefault()
              const field = e.currentTarget.elements.namedItem(
                'link',
              ) as HTMLInputElement
              const value = field.value.trim()
              field.value = ''
              void connect(value)
            }}
          >
            <label>
              Private Potty loopback link
              <input name="link" type="password" autoComplete="off" required />
            </label>
            <button disabled={loading}>Connect to host</button>
          </form>
        )}
      </div>
    </div>
  )
}
createRoot(document.getElementById('root') as HTMLElement).render(
  NETBIRD_BUILD ? <NetbirdWorkspace Dashboard={Dashboard} /> : <App />,
)
