import { useEffect, useRef, useState } from 'react'
import { endpoint, type Target } from './Display.tsx'
import { deadline, message, type Run } from './reviews.ts'
import { Tool, Modal, Problem } from './ui.tsx'

// Inventory is passive. A separate user gesture is required before any
// request can reach an undeclared listener, even if it is in our own VM.
export function Ports({
  run,
  temporary,
  open,
  restart,
  logs,
}: {
  run: Run
  temporary?: Target['temporary']
  open: (target: Target) => void
  restart: (name: string) => void
  logs: (name: string) => void
}) {
  const [inventory, display] = useState<number[]>()
  const [revision, update] = useState(0)
  const [error, warn] = useState('')
  const [port, ask] = useState<number>()
  const [busy, working] = useState(false)
  const pending = useRef<AbortController | undefined>(undefined)
  const { env } = run
  const generation = env.signal
  const ready = env.state === 'ready'
  const manifest = env.manifest
  const names = env.services()
  const unavailable = env.unavailableServices()
  const managed = names.map((name) => manifest.services[name]!.port)
  const others = inventory?.filter((value) => !managed.includes(value))
  useEffect(() => {
    let ended = false
    display(undefined)
    warn('')
    // A replacement publishes its next signal before service channels finish
    // opening. Wait for readiness before reading the new guest's socket table.
    if (!ready || generation.aborted) return
    void env.listPorts().then(
      (result) => {
        if (!ended && !generation.aborted) display(result)
      },
      () => {
        if (!ended && !generation.aborted)
          warn(
            'Unable to read the guest socket table. Check again or inspect the logs.',
          )
      },
    )
    return () => {
      ended = true
    }
  }, [env, generation, ready, revision])
  useEffect(
    () => () => {
      pending.current?.abort()
    },
    [generation],
  )
  function cancel() {
    pending.current?.abort()
    pending.current = undefined
    ask(undefined)
    working(false)
  }
  async function approve(port: number) {
    if (pending.current || generation.aborted) return
    const owner = new AbortController()
    pending.current = owner
    working(true)
    try {
      const temporary = await env.openPort(port, {
        signal: owner.signal,
        expiresAt: Math.min(Date.now() + 300000, deadline(run.source)),
      })
      if (owner.signal.aborted || temporary.signal.aborted) {
        temporary.close()
        return
      }
      open({ temporary })
    } catch (error) {
      if (!owner.signal.aborted && !generation.aborted) warn(message(error))
    } finally {
      if (pending.current === owner) {
        pending.current = undefined
        ask(undefined)
        working(false)
      }
    }
  }
  return (
    <section className="ports">
      <div className="port-actions">
        <h3>Guest ports</h3>
        <Tool
          label="Check ports"
          icon="refresh"
          onClick={() => update((n) => n + 1)}
        />
      </div>
      <p>
        These listeners belong to browser Linux. Check again after starting or
        stopping a server.
      </p>
      {error && <Problem text={error} onClose={() => warn('')} />}
      {names.map((name) => {
        const entry = manifest.services[name]!
        const listening = inventory?.includes(entry.port)
        const stopped = unavailable.includes(name)
        const waiting = entry.dependsOn.filter((dep) =>
          unavailable.includes(dep),
        )
        return (
          <article key={name}>
            <div className="port-id">
              <strong>{name}</strong>
              <code>:{entry.port}</code>
              {stopped ? (
                <strong className="restart-error">
                  {waiting.length
                    ? 'Waiting for ' + waiting.join(', ')
                    : 'Unavailable'}
                </strong>
              ) : (
                inventory && (
                  <span className="listening">
                    <i className={listening ? 'dot' : 'dot disconnected'} />
                    {listening ? 'Listening' : 'Not listening'}
                  </span>
                )
              )}
            </div>
            <p>{entry.paths.join(' · ')}</p>
            {stopped && (
              <p>
                {waiting.length
                  ? 'Start the required services before restarting this one.'
                  : 'Check logs and save a fix in Files if needed. Restart this service when ready.'}
              </p>
            )}
            <div className="controls">
              <Tool
                label={'Open ' + name}
                icon="app"
                disabled={stopped}
                onClick={() => open(endpoint(run, name))}
              />
              <Tool
                label={'Restart ' + name}
                icon="refresh"
                disabled={!ready || waiting.length > 0}
                onClick={() => restart(name)}
              />
              <Tool
                label={'Logs for ' + name}
                icon="logs"
                compact
                onClick={() => logs(name)}
              />
            </div>
          </article>
        )
      })}
      {others && (
        <article>
          <h3>{others.length ? 'Other listeners' : 'No other listeners'}</h3>
          {others.length > 0 && (
            <>
              <p>
                Open a temporary HTTP view for a server you started in the
                terminal.
              </p>
              <div className="controls">
                {others.map((port) => (
                  <Tool
                    key={port}
                    icon="app"
                    label={
                      temporary?.port === port
                        ? 'Viewing :' + port
                        : 'Inspect :' + port
                    }
                    disabled={temporary?.port === port}
                    onClick={() => ask(port)}
                  />
                ))}
              </div>
            </>
          )}
        </article>
      )}
      {port !== undefined && (
        <Modal title={'Preview guest port :' + port + '?'} close={cancel}>
          <p>
            Give an isolated display GET and HEAD access to all paths on this
            guest port for up to five minutes. This includes any server that
            takes over the port. Even a GET can change data.
          </p>
          <p>
            Choosing another service or revoking the view closes its tabs. Your
            computer’s ports stay private.
          </p>
          <footer>
            <button type="button" onClick={cancel}>
              Cancel
            </button>
            <button
              type="button"
              className="primary"
              disabled={busy}
              onClick={() => void approve(port)}
            >
              Allow up to 5 minutes
            </button>
          </footer>
        </Modal>
      )}
    </section>
  )
}
